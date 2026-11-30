//! Which workloads a shutdown stops, in which order, and the file that puts them back.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// PV CSI drivers (and the inline volume type) that put data on the NAS.
pub const NAS_DRIVERS: [&str; 3] = ["smb.csi.k8s.io", "nfs.csi.k8s.io", "nfs"];
pub const ARGOCD_NAMESPACE: &str = "argocd";
pub const ARGOCD_CONTROLLER: &str = "argocd-application-controller";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum Kind {
    Deployment,
    StatefulSet,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub struct WorkloadRef {
    pub namespace: String,
    pub kind: Kind,
    pub name: String,
}

impl WorkloadRef {
    pub fn key(&self) -> String {
        format!("{}/{:?}/{}", self.namespace, self.kind, self.name)
    }

    fn matches(&self, pattern: &str) -> bool {
        pattern == self.key() || pattern == format!("{}/*", self.namespace)
    }
}

/// `ns/*` or `ns/Deployment/name` or `ns/StatefulSet/name`.
pub fn valid_pattern(p: &str) -> bool {
    let parts: Vec<&str> = p.split('/').collect();
    match parts.as_slice() {
        [ns, "*"] => !ns.is_empty(),
        [ns, kind, name] => {
            !ns.is_empty() && !name.is_empty() && matches!(*kind, "Deployment" | "StatefulSet")
        }
        _ => false,
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Workload {
    pub id: WorkloadRef,
    pub replicas: i32,
    /// `spec.selector.matchLabels` as `a=b,c=d`.
    pub selector: String,
    /// PVC names the pod template mounts.
    pub claims: Vec<String>,
    pub inline_nfs: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CronJobInfo {
    pub namespace: String,
    pub name: String,
    pub suspended: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NodeInfo {
    pub name: String,
    /// `InternalIP`.
    pub ip: String,
    pub ready: bool,
    pub unschedulable: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ClusterSnapshot {
    pub workloads: Vec<Workload>,
    /// (namespace, claim) → the bound PV's CSI driver, or `nfs`.
    pub claim_drivers: HashMap<(String, String), String>,
    pub cronjobs: Vec<CronJobInfo>,
    pub nodes: Vec<NodeInfo>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PlanRules {
    pub keep_namespaces: Vec<String>,
    pub first: Vec<String>,
    pub last: Vec<String>,
    pub exclude: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct StopPlan {
    /// first, middle, last.
    pub groups: [Vec<WorkloadRef>; 3],
    pub cronjobs: Vec<(String, String)>,
    pub cordon: Vec<String>,
    pub argocd: Option<WorkloadRef>,
}

impl StopPlan {
    pub fn total(&self) -> u32 {
        self.groups.iter().map(|g| g.len() as u32).sum()
    }

    pub fn preview(&self) -> [Vec<String>; 3] {
        self.groups
            .clone()
            .map(|g| g.iter().map(WorkloadRef::key).collect())
    }
}

fn nas_writer(w: &Workload, drivers: &HashMap<(String, String), String>) -> bool {
    w.inline_nfs
        || w.claims.iter().any(|c| {
            drivers
                .get(&(w.id.namespace.clone(), c.clone()))
                .is_some_and(|d| NAS_DRIVERS.contains(&d.as_str()))
        })
}

pub fn plan(snap: &ClusterSnapshot, rules: &PlanRules) -> StopPlan {
    let mut out = StopPlan::default();
    for w in &snap.workloads {
        if w.id.namespace == ARGOCD_NAMESPACE {
            if w.id.kind == Kind::StatefulSet && w.id.name == ARGOCD_CONTROLLER {
                out.argocd = Some(w.id.clone());
            }
            continue;
        }
        if rules.keep_namespaces.contains(&w.id.namespace)
            || rules.exclude.iter().any(|p| w.id.matches(p))
            || w.replicas <= 0
        {
            continue;
        }
        let group = if rules.last.iter().any(|p| w.id.matches(p)) {
            2
        } else if rules.first.iter().any(|p| w.id.matches(p)) || nas_writer(w, &snap.claim_drivers)
        {
            0
        } else {
            1
        };
        out.groups[group].push(w.id.clone());
    }
    for g in &mut out.groups {
        g.sort_by_key(WorkloadRef::key);
    }
    out.cronjobs = snap
        .cronjobs
        .iter()
        .filter(|c| {
            !c.suspended
                && c.namespace != ARGOCD_NAMESPACE
                && !rules.keep_namespaces.contains(&c.namespace)
        })
        .map(|c| (c.namespace.clone(), c.name.clone()))
        .collect();
    out.cordon = snap
        .nodes
        .iter()
        .filter(|n| !n.unschedulable)
        .map(|n| n.name.clone())
        .collect();
    out
}

/// One workload's count before the shutdown.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    pub id: WorkloadRef,
    pub replicas: i32,
    /// 0 first, 1 middle, 2 last (restored in reverse).
    pub group: u8,
}

/// `power-restore.json`: what a restore puts back.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RestoreFile {
    pub workloads: Vec<Saved>,
    /// CronJobs this shutdown suspended.
    pub cronjobs: Vec<(String, String)>,
    /// Nodes this shutdown cordoned.
    pub cordoned: Vec<String>,
    pub argocd: Option<Saved>,
}

impl RestoreFile {
    pub fn is_empty(&self) -> bool {
        self.workloads.is_empty()
            && self.cronjobs.is_empty()
            && self.cordoned.is_empty()
            && self.argocd.is_none()
    }

    /// Save the originals of everything `plan` touches; entries already in
    /// the file are kept as they are.
    pub fn record(&mut self, snap: &ClusterSnapshot, plan: &StopPlan) {
        let replicas = |id: &WorkloadRef| {
            snap.workloads
                .iter()
                .find(|w| &w.id == id)
                .map(|w| w.replicas)
                .unwrap_or(0)
        };
        for (group, ids) in plan.groups.iter().enumerate() {
            for id in ids {
                if self.workloads.iter().any(|s| &s.id == id) {
                    continue;
                }
                self.workloads.push(Saved {
                    id: id.clone(),
                    replicas: replicas(id),
                    group: group as u8,
                });
            }
        }
        if self.argocd.is_none() {
            if let Some(id) = &plan.argocd {
                let n = replicas(id);
                if n > 0 {
                    self.argocd = Some(Saved {
                        id: id.clone(),
                        replicas: n,
                        group: 0,
                    });
                }
            }
        }
        for c in &plan.cronjobs {
            if !self.cronjobs.contains(c) {
                self.cronjobs.push(c.clone());
            }
        }
        for n in &plan.cordon {
            if !self.cordoned.contains(n) {
                self.cordoned.push(n.clone());
            }
        }
    }

    /// Last group first, then by key.
    pub fn restore_order(&self) -> Vec<Saved> {
        let mut v = self.workloads.clone();
        v.sort_by(|a, b| {
            b.group
                .cmp(&a.group)
                .then_with(|| a.id.key().cmp(&b.id.key()))
        });
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn wl(ns: &str, kind: Kind, name: &str, replicas: i32, claims: &[&str]) -> Workload {
        Workload {
            id: WorkloadRef {
                namespace: ns.into(),
                kind,
                name: name.into(),
            },
            replicas,
            selector: format!("app={name}"),
            claims: claims.iter().map(|c| c.to_string()).collect(),
            inline_nfs: false,
        }
    }

    fn snapshot() -> ClusterSnapshot {
        let mut claim_drivers = HashMap::new();
        claim_drivers.insert(
            ("arr-stack".to_string(), "media".to_string()),
            "smb.csi.k8s.io".to_string(),
        );
        claim_drivers.insert(
            ("plane".to_string(), "db-data".to_string()),
            "driver.longhorn.io".to_string(),
        );
        ClusterSnapshot {
            workloads: vec![
                wl("arr-stack", Kind::Deployment, "sonarr", 1, &["media"]),
                wl("plane", Kind::StatefulSet, "db", 1, &["db-data"]),
                wl("plane", Kind::Deployment, "web", 2, &[]),
                wl("monitoring", Kind::Deployment, "prometheus", 1, &[]),
                wl("pihole", Kind::Deployment, "pihole", 1, &[]),
                wl("n8n", Kind::Deployment, "n8n", 0, &[]),
                wl("twenty", Kind::Deployment, "server", 1, &[]),
                wl(
                    "argocd",
                    Kind::StatefulSet,
                    "argocd-application-controller",
                    1,
                    &[],
                ),
                wl("argocd", Kind::Deployment, "argocd-server", 1, &[]),
            ],
            claim_drivers,
            cronjobs: vec![
                CronJobInfo {
                    namespace: "plane".into(),
                    name: "backup".into(),
                    suspended: false,
                },
                CronJobInfo {
                    namespace: "kube-system".into(),
                    name: "x".into(),
                    suspended: false,
                },
                CronJobInfo {
                    namespace: "n8n".into(),
                    name: "y".into(),
                    suspended: true,
                },
            ],
            nodes: vec![
                NodeInfo {
                    name: "a".into(),
                    ip: "192.168.0.9".into(),
                    ready: true,
                    unschedulable: false,
                },
                NodeInfo {
                    name: "b".into(),
                    ip: "192.168.0.98".into(),
                    ready: true,
                    unschedulable: true,
                },
            ],
        }
    }

    fn rules() -> PlanRules {
        PlanRules {
            keep_namespaces: vec!["pihole".into(), "kube-system".into()],
            first: vec![],
            last: vec!["plane/StatefulSet/db".into()],
            exclude: vec!["twenty/*".into()],
        }
    }

    #[test]
    fn groups_keep_exclude_and_argocd() {
        let p = plan(&snapshot(), &rules());
        assert_eq!(
            p.preview(),
            [
                vec!["arr-stack/Deployment/sonarr".to_string()],
                vec![
                    "monitoring/Deployment/prometheus".to_string(),
                    "plane/Deployment/web".to_string()
                ],
                vec!["plane/StatefulSet/db".to_string()],
            ]
        );
        assert_eq!(p.total(), 4);
        assert_eq!(
            p.argocd.as_ref().map(|w| w.key()),
            Some("argocd/StatefulSet/argocd-application-controller".to_string())
        );
        assert_eq!(
            p.cronjobs,
            vec![("plane".to_string(), "backup".to_string())]
        );
        assert_eq!(p.cordon, vec!["a".to_string()]);
    }

    #[test]
    fn first_pattern_and_inline_nfs() {
        let mut s = snapshot();
        s.workloads[6].inline_nfs = true; // twenty/server, but excluded
        s.workloads[3].inline_nfs = true; // monitoring/prometheus
        let mut r = rules();
        r.first = vec!["plane/*".into()];
        let p = plan(&s, &r);
        assert_eq!(
            p.preview()[0],
            vec![
                "arr-stack/Deployment/sonarr".to_string(),
                "monitoring/Deployment/prometheus".to_string(),
                "plane/Deployment/web".to_string(),
            ]
        );
        // last wins over first
        assert_eq!(p.preview()[2], vec!["plane/StatefulSet/db".to_string()]);
    }

    #[test]
    fn restore_file_keeps_the_first_counts() {
        let s = snapshot();
        let p = plan(&s, &rules());
        let mut f = RestoreFile::default();
        assert!(f.is_empty());
        f.record(&s, &p);
        assert_eq!(f.workloads.len(), 4);
        assert_eq!(f.argocd.as_ref().map(|a| a.replicas), Some(1));
        assert_eq!(f.cordoned, vec!["a".to_string()]);

        // a second outage mid-restore: web came back at 1 of 2 replicas
        let mut s2 = s.clone();
        s2.workloads[2].replicas = 1;
        s2.workloads[7].replicas = 0; // argocd still paused
        s2.nodes[0].unschedulable = true;
        let p2 = plan(&s2, &rules());
        f.record(&s2, &p2);
        let web = f.workloads.iter().find(|w| w.id.name == "web").unwrap();
        assert_eq!(web.replicas, 2);
        assert_eq!(f.argocd.as_ref().map(|a| a.replicas), Some(1));
        assert_eq!(f.cordoned, vec!["a".to_string()]);

        let order: Vec<String> = f.restore_order().iter().map(|w| w.id.key()).collect();
        assert_eq!(order[0], "plane/StatefulSet/db");
        assert_eq!(order[3], "arr-stack/Deployment/sonarr");

        let json = serde_json::to_string(&f).unwrap();
        let back: RestoreFile = serde_json::from_str(&json).unwrap();
        assert_eq!(back, f);
    }

    #[test]
    fn patterns() {
        for ok in [
            "plane/*",
            "plane/Deployment/web",
            "arr-stack/StatefulSet/db-0",
        ] {
            assert!(valid_pattern(ok), "{ok}");
        }
        for bad in [
            "plane",
            "plane/Pod/x",
            "/Deployment/x",
            "plane/Deployment/",
            "a/b/c/d",
            "*",
        ] {
            assert!(!valid_pattern(bad), "{bad}");
        }
    }
}
