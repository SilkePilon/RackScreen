//! The Kubernetes side of a UPS shutdown: stop apps, wait for Longhorn, put everything back.

use std::future::Future;
use std::path::Path;
use std::time::Duration;

use anyhow::{Context, Result};
use k8s_openapi::api::apps::v1::{Deployment, StatefulSet};
use k8s_openapi::api::authorization::v1::{
    ResourceAttributes, SelfSubjectAccessReview, SelfSubjectAccessReviewSpec,
};
use k8s_openapi::api::batch::v1::CronJob;
use k8s_openapi::api::core::v1::{
    Node, PersistentVolume, PersistentVolumeClaim, Pod, PodTemplateSpec,
};
use k8s_openapi::apimachinery::pkg::apis::meta::v1::LabelSelector;
use kube::api::{
    ApiResource, DynamicObject, GroupVersionKind, ListParams, Patch, PatchParams, PostParams,
};
use kube::config::{AuthInfo, KubeConfigOptions, Kubeconfig};
use kube::{Api, Client, Config};
use rackscreen_core::power::plan::{
    plan, ClusterSnapshot, CronJobInfo, Kind, NodeInfo, PlanRules, RestoreFile, Workload,
    WorkloadRef,
};
use serde_json::json;
use tokio::sync::watch;

const POLL: Duration = Duration::from_secs(2);
const READY_POLL: Duration = Duration::from_secs(5);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StepProgress {
    pub apps_stopped: u32,
    pub apps_total: u32,
    pub volumes_left: u32,
}

/// One permission the ServiceAccount needs (`SelfSubjectAccessReview`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Check {
    pub verb: &'static str,
    pub group: &'static str,
    pub resource: &'static str,
}

const fn check(verb: &'static str, group: &'static str, resource: &'static str) -> Check {
    Check {
        verb,
        group,
        resource,
    }
}

pub const CHECKS: &[Check] = &[
    check("list", "apps", "deployments"),
    check("patch", "apps", "deployments"),
    check("list", "apps", "statefulsets"),
    check("patch", "apps", "statefulsets"),
    check("list", "batch", "cronjobs"),
    check("patch", "batch", "cronjobs"),
    check("list", "", "nodes"),
    check("patch", "", "nodes"),
    check("list", "", "pods"),
    check("list", "", "persistentvolumes"),
    check("list", "", "persistentvolumeclaims"),
    check("list", "longhorn.io", "volumes"),
];

pub trait Cluster: Send + Sync + 'static {
    fn snapshot(&self) -> impl Future<Output = Result<ClusterSnapshot>> + Send;
    fn scale(&self, w: &WorkloadRef, replicas: i32) -> impl Future<Output = Result<()>> + Send;
    fn cordon(&self, node: &str, on: bool) -> impl Future<Output = Result<()>> + Send;
    fn suspend_cronjob(
        &self,
        ns: &str,
        name: &str,
        on: bool,
    ) -> impl Future<Output = Result<()>> + Send;
    fn pods_running(&self, ns: &str, selector: &str) -> impl Future<Output = Result<u32>> + Send;
    fn attached_volumes(&self, keep: &[String]) -> impl Future<Output = Result<u32>> + Send;
    fn can_i(&self, checks: &[Check]) -> impl Future<Output = Result<Vec<(Check, bool)>>> + Send;
}

pub fn load_restore(path: &Path) -> Result<Option<RestoreFile>> {
    match std::fs::read(path) {
        Ok(b) => Ok(Some(
            serde_json::from_slice(&b).with_context(|| format!("parse {}", path.display()))?,
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e).with_context(|| format!("read {}", path.display())),
    }
}

/// Written to a temp file and renamed, so a power cut mid-write leaves the
/// old file.
pub fn save_restore(path: &Path, f: &RestoreFile) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(f)?)
        .with_context(|| format!("write {}", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("rename to {}", path.display()))
}

type Log<'a> = &'a (dyn Fn(String) + Send + Sync);

pub async fn stop_apps<C: Cluster>(
    c: &C,
    rules: &PlanRules,
    restore_path: &Path,
    dry: bool,
    progress: &watch::Sender<StepProgress>,
    log: Log<'_>,
) -> Result<()> {
    let snap = c.snapshot().await.context("read the cluster")?;
    let p = plan(&snap, rules);
    progress.send_modify(|s| {
        s.apps_total = p.total();
        s.apps_stopped = 0;
    });
    if dry {
        if let Some(a) = &p.argocd {
            log(format!("would pause argocd ({})", a.key()));
        }
        for n in &p.cordon {
            log(format!("would cordon {n}"));
        }
        for (ns, name) in &p.cronjobs {
            log(format!("would suspend cronjob {ns}/{name}"));
        }
        for (i, g) in p.groups.iter().enumerate() {
            for w in g {
                log(format!("would scale {} to 0 (group {})", w.key(), i + 1));
            }
        }
        return Ok(());
    }
    // originals first: a cut during the steps below still restores
    let mut file = load_restore(restore_path)?.unwrap_or_default();
    file.record(&snap, &p);
    save_restore(restore_path, &file)?;

    if let Some(a) = &p.argocd {
        if let Err(e) = c.scale(a, 0).await {
            log(format!("pause argocd: {e:#}"));
        }
    }
    for n in &p.cordon {
        if let Err(e) = c.cordon(n, true).await {
            log(format!("cordon {n}: {e:#}"));
        }
    }
    for (ns, name) in &p.cronjobs {
        if let Err(e) = c.suspend_cronjob(ns, name, true).await {
            log(format!("suspend {ns}/{name}: {e:#}"));
        }
    }
    let selector = |id: &WorkloadRef| {
        snap.workloads
            .iter()
            .find(|w| &w.id == id)
            .map(|w| w.selector.clone())
            .unwrap_or_default()
    };
    for group in &p.groups {
        for w in group {
            if let Err(e) = c.scale(w, 0).await {
                log(format!("scale {} to 0: {e:#}", w.key()));
            }
        }
        // the next group starts when this one's pods are gone
        let mut left: Vec<&WorkloadRef> = group.iter().collect();
        while !left.is_empty() {
            let mut still = Vec::new();
            for w in left {
                let sel = selector(w);
                // a workload without a selector cannot be watched: count it as gone
                if !sel.is_empty() && c.pods_running(&w.namespace, &sel).await.unwrap_or(1) > 0 {
                    still.push(w);
                } else {
                    progress.send_modify(|s| s.apps_stopped += 1);
                }
            }
            left = still;
            if !left.is_empty() {
                tokio::time::sleep(POLL).await;
            }
        }
    }
    log(format!("{} apps stopped", p.total()));
    Ok(())
}

pub async fn wait_volumes<C: Cluster>(
    c: &C,
    keep: &[String],
    dry: bool,
    progress: &watch::Sender<StepProgress>,
    log: Log<'_>,
) -> Result<()> {
    loop {
        let n = c
            .attached_volumes(keep)
            .await
            .context("read Longhorn volumes")?;
        progress.send_modify(|s| s.volumes_left = n);
        if dry {
            log(format!("{n} Longhorn volumes attached now"));
            return Ok(());
        }
        if n == 0 {
            log("all Longhorn volumes detached".into());
            return Ok(());
        }
        tokio::time::sleep(POLL).await;
    }
}

pub async fn restore<C: Cluster>(
    c: &C,
    restore_path: &Path,
    ready_timeout: Duration,
    extra_ready: &(dyn Fn() -> bool + Send + Sync),
    progress: &watch::Sender<StepProgress>,
    log: Log<'_>,
) -> Result<()> {
    let Some(file) = load_restore(restore_path)? else {
        log("nothing to restore".into());
        return Ok(());
    };
    let deadline = tokio::time::Instant::now() + ready_timeout;
    loop {
        let nodes_ready = c
            .snapshot()
            .await
            .map(|s| !s.nodes.is_empty() && s.nodes.iter().all(|n| n.ready))
            .unwrap_or(false);
        if nodes_ready && extra_ready() {
            break;
        }
        if tokio::time::Instant::now() >= deadline {
            log("not every node or host is back; restoring anyway".into());
            break;
        }
        tokio::time::sleep(READY_POLL).await;
    }
    let order = file.restore_order();
    progress.send_modify(|s| {
        s.apps_total = order.len() as u32;
        s.apps_stopped = 0;
    });
    let mut errors = Vec::new();
    for s in &order {
        match c.scale(&s.id, s.replicas).await {
            Ok(()) => progress.send_modify(|p| p.apps_stopped += 1),
            Err(e) => errors.push(format!("scale {} to {}: {e:#}", s.id.key(), s.replicas)),
        }
    }
    for (ns, name) in &file.cronjobs {
        if let Err(e) = c.suspend_cronjob(ns, name, false).await {
            errors.push(format!("resume cronjob {ns}/{name}: {e:#}"));
        }
    }
    for n in &file.cordoned {
        if let Err(e) = c.cordon(n, false).await {
            errors.push(format!("uncordon {n}: {e:#}"));
        }
    }
    if let Some(a) = &file.argocd {
        if let Err(e) = c.scale(&a.id, a.replicas).await {
            errors.push(format!("resume argocd: {e:#}"));
        }
    }
    if errors.is_empty() {
        std::fs::remove_file(restore_path)
            .with_context(|| format!("remove {}", restore_path.display()))?;
        log(format!("restored {} apps", order.len()));
        Ok(())
    } else {
        anyhow::bail!(errors.join("; "))
    }
}

/// A client with the existing kubeconfig's server and CA, authenticated as
/// the `rackscreen-power` ServiceAccount.
pub async fn make_power_client(kubeconfig: &Path, token: &str) -> Result<Client> {
    let kc = Kubeconfig::read_from(kubeconfig)
        .with_context(|| format!("read {}", kubeconfig.display()))?;
    let mut cfg = Config::from_custom_kubeconfig(kc, &KubeConfigOptions::default())
        .await
        .context("kubeconfig")?;
    cfg.auth_info = AuthInfo {
        token: Some(token.trim().to_owned().into()),
        ..Default::default()
    };
    Client::try_from(cfg).context("client")
}

pub struct KubeCluster {
    client: Client,
}

impl KubeCluster {
    pub fn new(client: Client) -> KubeCluster {
        KubeCluster { client }
    }
}

fn selector_string(sel: Option<&LabelSelector>) -> String {
    let mut v: Vec<String> = sel
        .and_then(|s| s.match_labels.as_ref())
        .map(|m| m.iter().map(|(k, v)| format!("{k}={v}")).collect())
        .unwrap_or_default();
    v.sort();
    v.join(",")
}

fn template_volumes(t: &PodTemplateSpec) -> (Vec<String>, bool) {
    let vols = t
        .spec
        .as_ref()
        .and_then(|s| s.volumes.as_ref())
        .cloned()
        .unwrap_or_default();
    let claims = vols
        .iter()
        .filter_map(|v| {
            v.persistent_volume_claim
                .as_ref()
                .map(|c| c.claim_name.clone())
        })
        .collect();
    let nfs = vols.iter().any(|v| v.nfs.is_some());
    (claims, nfs)
}

fn workload(
    ns: Option<String>,
    name: Option<String>,
    kind: Kind,
    replicas: Option<i32>,
    sel: Option<&LabelSelector>,
    t: &PodTemplateSpec,
) -> Option<Workload> {
    let (claims, inline_nfs) = template_volumes(t);
    Some(Workload {
        id: WorkloadRef {
            namespace: ns?,
            kind,
            name: name?,
        },
        replicas: replicas.unwrap_or(1),
        selector: selector_string(sel),
        claims,
        inline_nfs,
    })
}

fn longhorn_volumes() -> ApiResource {
    ApiResource::from_gvk_with_plural(
        &GroupVersionKind::gvk("longhorn.io", "v1beta2", "Volume"),
        "volumes",
    )
}

impl Cluster for KubeCluster {
    async fn snapshot(&self) -> Result<ClusterSnapshot> {
        let lp = ListParams::default();
        let mut out = ClusterSnapshot::default();
        for d in Api::<Deployment>::all(self.client.clone())
            .list(&lp)
            .await?
            .items
        {
            let spec = d.spec.unwrap_or_default();
            out.workloads.extend(workload(
                d.metadata.namespace,
                d.metadata.name,
                Kind::Deployment,
                spec.replicas,
                Some(&spec.selector),
                &spec.template,
            ));
        }
        for s in Api::<StatefulSet>::all(self.client.clone())
            .list(&lp)
            .await?
            .items
        {
            let spec = s.spec.unwrap_or_default();
            out.workloads.extend(workload(
                s.metadata.namespace,
                s.metadata.name,
                Kind::StatefulSet,
                spec.replicas,
                Some(&spec.selector),
                &spec.template,
            ));
        }
        let pvs = Api::<PersistentVolume>::all(self.client.clone())
            .list(&lp)
            .await?
            .items;
        let driver_of = |pv_name: &str| {
            pvs.iter()
                .find(|p| p.metadata.name.as_deref() == Some(pv_name))
                .and_then(|p| p.spec.as_ref())
                .and_then(|s| {
                    s.csi
                        .as_ref()
                        .map(|c| c.driver.clone())
                        .or_else(|| s.nfs.as_ref().map(|_| "nfs".to_string()))
                })
        };
        for c in Api::<PersistentVolumeClaim>::all(self.client.clone())
            .list(&lp)
            .await?
            .items
        {
            let (Some(ns), Some(name)) = (c.metadata.namespace, c.metadata.name) else {
                continue;
            };
            if let Some(d) = c
                .spec
                .and_then(|s| s.volume_name)
                .and_then(|v| driver_of(&v))
            {
                out.claim_drivers.insert((ns, name), d);
            }
        }
        for j in Api::<CronJob>::all(self.client.clone())
            .list(&lp)
            .await?
            .items
        {
            let (Some(namespace), Some(name)) = (j.metadata.namespace, j.metadata.name) else {
                continue;
            };
            out.cronjobs.push(CronJobInfo {
                namespace,
                name,
                suspended: j.spec.and_then(|s| s.suspend).unwrap_or(false),
            });
        }
        for n in Api::<Node>::all(self.client.clone()).list(&lp).await?.items {
            let st = n.status.unwrap_or_default();
            out.nodes.push(NodeInfo {
                name: n.metadata.name.unwrap_or_default(),
                ip: st
                    .addresses
                    .unwrap_or_default()
                    .into_iter()
                    .find(|a| a.type_ == "InternalIP")
                    .map(|a| a.address)
                    .unwrap_or_default(),
                ready: st
                    .conditions
                    .unwrap_or_default()
                    .iter()
                    .any(|c| c.type_ == "Ready" && c.status == "True"),
                unschedulable: n.spec.and_then(|s| s.unschedulable).unwrap_or(false),
            });
        }
        Ok(out)
    }

    async fn scale(&self, w: &WorkloadRef, replicas: i32) -> Result<()> {
        let patch = Patch::Merge(json!({ "spec": { "replicas": replicas } }));
        let pp = PatchParams::default();
        match w.kind {
            Kind::Deployment => {
                Api::<Deployment>::namespaced(self.client.clone(), &w.namespace)
                    .patch(&w.name, &pp, &patch)
                    .await?;
            }
            Kind::StatefulSet => {
                Api::<StatefulSet>::namespaced(self.client.clone(), &w.namespace)
                    .patch(&w.name, &pp, &patch)
                    .await?;
            }
        }
        Ok(())
    }

    async fn cordon(&self, node: &str, on: bool) -> Result<()> {
        Api::<Node>::all(self.client.clone())
            .patch(
                node,
                &PatchParams::default(),
                &Patch::Merge(json!({ "spec": { "unschedulable": on } })),
            )
            .await?;
        Ok(())
    }

    async fn suspend_cronjob(&self, ns: &str, name: &str, on: bool) -> Result<()> {
        Api::<CronJob>::namespaced(self.client.clone(), ns)
            .patch(
                name,
                &PatchParams::default(),
                &Patch::Merge(json!({ "spec": { "suspend": on } })),
            )
            .await?;
        Ok(())
    }

    async fn pods_running(&self, ns: &str, selector: &str) -> Result<u32> {
        let pods = Api::<Pod>::namespaced(self.client.clone(), ns)
            .list(&ListParams::default().labels(selector))
            .await?;
        Ok(pods.items.len() as u32)
    }

    async fn attached_volumes(&self, keep: &[String]) -> Result<u32> {
        let api: Api<DynamicObject> =
            Api::namespaced_with(self.client.clone(), "longhorn-system", &longhorn_volumes());
        let vols = api.list(&ListParams::default()).await?;
        Ok(vols
            .items
            .iter()
            .filter(|v| v.data["status"]["state"].as_str() == Some("attached"))
            .filter(|v| {
                let ns = v.data["status"]["kubernetesStatus"]["namespace"]
                    .as_str()
                    .unwrap_or("");
                !keep.iter().any(|k| k == ns)
            })
            .count() as u32)
    }

    async fn can_i(&self, checks: &[Check]) -> Result<Vec<(Check, bool)>> {
        let api = Api::<SelfSubjectAccessReview>::all(self.client.clone());
        let mut out = Vec::new();
        for c in checks {
            let review = SelfSubjectAccessReview {
                spec: SelfSubjectAccessReviewSpec {
                    resource_attributes: Some(ResourceAttributes {
                        verb: Some(c.verb.into()),
                        group: Some(c.group.into()),
                        resource: Some(c.resource.into()),
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                ..Default::default()
            };
            let r = api.create(&PostParams::default(), &review).await?;
            out.push((*c, r.status.map(|s| s.allowed).unwrap_or(false)));
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rackscreen_core::power::plan::{CronJobInfo, Kind, NodeInfo, Workload, WorkloadRef};
    use std::collections::HashMap;
    use std::sync::Mutex;

    /// Pods vanish as soon as their workload is at 0; volumes detach after
    /// `volumes_after` reads.
    #[derive(Default)]
    struct Fake {
        snap: Mutex<ClusterSnapshot>,
        calls: Mutex<Vec<String>>,
        volume_reads: Mutex<u32>,
        volumes_after: u32,
        fail_scale: Option<String>,
    }

    impl Fake {
        fn new() -> Fake {
            let w = |ns: &str, kind, name: &str, n| Workload {
                id: WorkloadRef {
                    namespace: ns.into(),
                    kind,
                    name: name.into(),
                },
                replicas: n,
                selector: format!("app={name}"),
                claims: vec![],
                inline_nfs: name == "sonarr",
            };
            Fake {
                snap: Mutex::new(ClusterSnapshot {
                    workloads: vec![
                        w("arr-stack", Kind::Deployment, "sonarr", 1),
                        w("plane", Kind::Deployment, "web", 2),
                        w(
                            "argocd",
                            Kind::StatefulSet,
                            "argocd-application-controller",
                            1,
                        ),
                    ],
                    claim_drivers: HashMap::new(),
                    cronjobs: vec![CronJobInfo {
                        namespace: "plane".into(),
                        name: "backup".into(),
                        suspended: false,
                    }],
                    nodes: vec![NodeInfo {
                        name: "a".into(),
                        ip: "192.168.0.9".into(),
                        ready: true,
                        unschedulable: false,
                    }],
                }),
                volumes_after: 2,
                ..Fake::default()
            }
        }
        fn calls(&self) -> Vec<String> {
            self.calls.lock().unwrap().clone()
        }
    }

    impl Cluster for Fake {
        async fn snapshot(&self) -> Result<ClusterSnapshot> {
            Ok(self.snap.lock().unwrap().clone())
        }
        async fn scale(&self, w: &WorkloadRef, replicas: i32) -> Result<()> {
            if self.fail_scale.as_deref() == Some(w.name.as_str()) {
                anyhow::bail!("forbidden");
            }
            self.calls
                .lock()
                .unwrap()
                .push(format!("scale {} {replicas}", w.key()));
            let mut s = self.snap.lock().unwrap();
            if let Some(x) = s.workloads.iter_mut().find(|x| &x.id == w) {
                x.replicas = replicas;
            }
            Ok(())
        }
        async fn cordon(&self, node: &str, on: bool) -> Result<()> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("cordon {node} {on}"));
            Ok(())
        }
        async fn suspend_cronjob(&self, ns: &str, name: &str, on: bool) -> Result<()> {
            self.calls
                .lock()
                .unwrap()
                .push(format!("suspend {ns}/{name} {on}"));
            Ok(())
        }
        async fn pods_running(&self, ns: &str, selector: &str) -> Result<u32> {
            let s = self.snap.lock().unwrap();
            Ok(s.workloads
                .iter()
                .filter(|w| w.id.namespace == ns && w.selector == selector)
                .map(|w| w.replicas.max(0) as u32)
                .sum())
        }
        async fn attached_volumes(&self, _keep: &[String]) -> Result<u32> {
            let mut n = self.volume_reads.lock().unwrap();
            *n += 1;
            Ok(if *n > self.volumes_after { 0 } else { 3 })
        }
        async fn can_i(&self, checks: &[Check]) -> Result<Vec<(Check, bool)>> {
            Ok(checks.iter().map(|c| (*c, true)).collect())
        }
    }

    fn rules() -> PlanRules {
        PlanRules {
            keep_namespaces: vec!["kube-system".into()],
            ..PlanRules::default()
        }
    }

    fn quiet() -> impl Fn(String) + Send + Sync {
        |_l: String| {}
    }

    #[tokio::test(start_paused = true)]
    async fn stop_then_restore_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("power-restore.json");
        let c = Fake::new();
        let (tx, rx) = tokio::sync::watch::channel(StepProgress::default());

        stop_apps(&c, &rules(), &path, false, &tx, &quiet())
            .await
            .unwrap();
        assert_eq!(
            c.calls(),
            vec![
                "scale argocd/StatefulSet/argocd-application-controller 0",
                "cordon a true",
                "suspend plane/backup true",
                "scale arr-stack/Deployment/sonarr 0",
                "scale plane/Deployment/web 0",
            ]
        );
        assert_eq!(
            *rx.borrow(),
            StepProgress {
                apps_stopped: 2,
                apps_total: 2,
                volumes_left: 0
            }
        );
        let saved = load_restore(&path).unwrap().unwrap();
        assert_eq!(saved.workloads.len(), 2);

        wait_volumes(&c, &[], false, &tx, &quiet()).await.unwrap();
        assert_eq!(rx.borrow().volumes_left, 0);

        c.calls.lock().unwrap().clear();
        restore(&c, &path, Duration::from_secs(60), &|| true, &tx, &quiet())
            .await
            .unwrap();
        assert_eq!(
            c.calls(),
            vec![
                "scale plane/Deployment/web 2",
                "scale arr-stack/Deployment/sonarr 1",
                "suspend plane/backup false",
                "cordon a false",
                "scale argocd/StatefulSet/argocd-application-controller 1",
            ]
        );
        assert!(!path.exists(), "a full restore deletes the file");
    }

    #[tokio::test(start_paused = true)]
    async fn dry_run_touches_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("power-restore.json");
        let c = Fake::new();
        let (tx, rx) = tokio::sync::watch::channel(StepProgress::default());
        let lines = std::sync::Arc::new(Mutex::new(Vec::<String>::new()));
        let l2 = lines.clone();
        let log = move |l: String| l2.lock().unwrap().push(l);
        stop_apps(&c, &rules(), &path, true, &tx, &log)
            .await
            .unwrap();
        wait_volumes(&c, &[], true, &tx, &log).await.unwrap();
        assert!(c.calls().is_empty());
        assert!(!path.exists());
        assert_eq!(rx.borrow().apps_total, 2);
        let text = lines.lock().unwrap().join("\n");
        assert!(
            text.contains("would scale arr-stack/Deployment/sonarr to 0"),
            "{text}"
        );
        assert!(text.contains("would pause argocd"), "{text}");
    }

    #[tokio::test(start_paused = true)]
    async fn failed_restore_keeps_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("power-restore.json");
        let mut c = Fake::new();
        let (tx, _rx) = tokio::sync::watch::channel(StepProgress::default());
        stop_apps(&c, &rules(), &path, false, &tx, &quiet())
            .await
            .unwrap();
        c.fail_scale = Some("web".into());
        let e = restore(&c, &path, Duration::from_secs(60), &|| true, &tx, &quiet())
            .await
            .unwrap_err()
            .to_string();
        assert!(e.contains("plane/Deployment/web"), "{e}");
        assert!(path.exists());
    }

    #[tokio::test(start_paused = true)]
    async fn restore_waits_for_ready_then_gives_up_waiting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("power-restore.json");
        let c = Fake::new();
        let (tx, _rx) = tokio::sync::watch::channel(StepProgress::default());
        stop_apps(&c, &rules(), &path, false, &tx, &quiet())
            .await
            .unwrap();
        let start = tokio::time::Instant::now();
        // the NAS never answers: the wait ends at the timeout and restores anyway
        restore(&c, &path, Duration::from_secs(30), &|| false, &tx, &quiet())
            .await
            .unwrap();
        assert!(start.elapsed() >= Duration::from_secs(30));
        assert!(!path.exists());
    }
}
