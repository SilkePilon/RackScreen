//! What a source says about its link: up after a good answer, down with the
//! reason after failed ones.

use rackscreen_core::event::{Event, LinkTarget};
use rackscreen_core::links::{Fault, Reason};

use crate::electricity::HttpStatus;

/// An error that already knows its reason.
#[derive(Debug, thiserror::Error)]
#[error("{}", .0.text())]
pub struct Because(pub Reason);

pub fn because(fault: Fault, text: impl AsRef<str>) -> anyhow::Error {
    Because(Reason::new(fault, text)).into()
}

/// `e` as a reason for people. `who` is the service that was asked. The body
/// of an answer never gets in: some services echo the key they refused.
pub fn why(who: &str, e: &anyhow::Error) -> Reason {
    for cause in e.chain() {
        if let Some(h) = cause.downcast_ref::<HttpStatus>() {
            return http_status(who, h.status);
        }
        if let Some(b) = cause.downcast_ref::<Because>() {
            return b.0.clone();
        }
        if let Some(k) = cause.downcast_ref::<kube::Error>() {
            return match k {
                kube::Error::Api(status) if status.code == 404 => {
                    Reason::new(Fault::NotFound, format!("Kubernetes: {}", status.message))
                }
                kube::Error::Api(status) => http_status("Kubernetes", status.code),
                kube::Error::Auth(_) => {
                    Reason::new(Fault::Denied, "The login in the kubeconfig does not work.")
                }
                _ => no_answer("Kubernetes"),
            };
        }
        if let Some(r) = cause.downcast_ref::<reqwest::Error>() {
            return match r.status() {
                Some(s) => http_status(who, s.as_u16()),
                None if r.is_decode() => unreadable(who),
                None if r.is_builder() => Reason::new(
                    Fault::NotFound,
                    format!("The address of {who} is not valid."),
                ),
                None => no_answer(who),
            };
        }
        if cause.is::<serde_json::Error>() {
            return unreadable(who);
        }
        if cause.is::<std::io::Error>()
            || cause.is::<hyper::Error>()
            || cause.is::<tokio::time::error::Elapsed>()
        {
            return no_answer(who);
        }
    }
    Reason::new(Fault::Other, format!("{who}: {e}"))
}

pub fn http_status(who: &str, status: u16) -> Reason {
    match status {
        401 | 403 => Reason::new(
            Fault::Denied,
            format!("{who} refuses the login (HTTP {status})."),
        ),
        404 => Reason::new(
            Fault::NotFound,
            format!("{who} does not have what was asked for (HTTP 404)."),
        ),
        429 => Reason::new(
            Fault::Other,
            format!("{who} got too many requests (HTTP 429)."),
        ),
        _ => Reason::new(
            Fault::Other,
            format!("{who} answers with an error (HTTP {status})."),
        ),
    }
}

pub fn no_answer(who: &str) -> Reason {
    Reason::new(Fault::Unreachable, format!("{who} does not answer."))
}

fn unreadable(who: &str) -> Reason {
    Reason::new(
        Fault::Other,
        format!("{who} gives an answer that RackScreen cannot read."),
    )
}

/// The link of a source that polls. One failure in a row of good answers is
/// nothing to report; a refused login is, and so is a first try that fails.
pub struct LinkPoll {
    target: LinkTarget,
    who: &'static str,
    failures: u32,
    ever_up: bool,
}

impl LinkPoll {
    pub fn new(target: LinkTarget, who: &'static str) -> Self {
        Self {
            target,
            who,
            failures: 0,
            ever_up: false,
        }
    }

    /// Failed polls since the last good one.
    pub fn failures(&self) -> u32 {
        self.failures
    }

    pub fn ok(&mut self) -> Event {
        self.failures = 0;
        self.ever_up = true;
        Event::link_up(self.target)
    }

    pub fn failed(&mut self, e: &anyhow::Error) -> Option<Event> {
        self.failed_for(why(self.who, e))
    }

    pub fn failed_for(&mut self, reason: Reason) -> Option<Event> {
        self.failures = self.failures.saturating_add(1);
        let report = self.failures >= 2 || !self.ever_up || reason.fault() == Fault::Denied;
        report.then(|| Event::link_down(self.target, reason))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::{anyhow, Context};

    fn status(status: u16) -> anyhow::Error {
        HttpStatus {
            status,
            body: "bad key s3cret".into(),
        }
        .into()
    }

    #[test]
    fn a_status_becomes_a_sentence_without_the_body() {
        for (code, fault, text) in [
            (401, Fault::Denied, "GitHub refuses the login (HTTP 401)."),
            (
                429,
                Fault::Other,
                "GitHub got too many requests (HTTP 429).",
            ),
            (
                503,
                Fault::Other,
                "GitHub answers with an error (HTTP 503).",
            ),
        ] {
            let e = status(code).context("calendar");
            let r = why("GitHub", &e);
            assert_eq!((r.fault(), r.text()), (fault, text));
        }
    }

    #[test]
    fn other_errors_lose_their_secrets() {
        let e = anyhow!("cannot use http://u:s3cret@host/x?key=s3cret");
        assert_eq!(why("X", &e).text(), "X: cannot use http://host/x.");
        let io = std::io::Error::other("s3cret");
        let r = why("Prometheus", &anyhow::Error::new(io).context("request"));
        assert_eq!(r.fault(), Fault::Unreachable);
        assert_eq!(r.text(), "Prometheus does not answer.");
        let json = serde_json::from_str::<u8>("\"s3cret\"").context("page");
        let r = why("X", &json.unwrap_err());
        assert_eq!(r.text(), "X gives an answer that RackScreen cannot read.");
    }

    #[tokio::test]
    async fn a_url_with_a_token_stays_out_of_a_reqwest_error() {
        let e = crate::http::client()
            .get("http://user:s3cret@127.0.0.1:1/x?token=s3cret")
            .send()
            .await
            .context("request")
            .unwrap_err();
        assert_eq!(why("Jellyfin", &e).text(), "Jellyfin does not answer.");
    }

    #[test]
    fn an_error_can_bring_its_own_reason() {
        let e = because(Fault::NotFound, "There is no service for qbit").context("open");
        let r = why("qBittorrent", &e);
        assert_eq!(r.fault(), Fault::NotFound);
        assert_eq!(r.text(), "There is no service for qbit.");
    }

    #[test]
    fn one_missed_poll_is_no_news() {
        let is_down = |e: Option<Event>| matches!(e, Some(Event::Link { up: false, .. }));
        let mut l = LinkPoll::new(LinkTarget::Rain, "Buienradar");
        assert!(is_down(l.failed(&status(500))), "it never worked");
        assert_eq!(l.ok(), Event::link_up(LinkTarget::Rain));
        assert_eq!(l.failed(&status(500)), None);
        assert!(is_down(l.failed(&status(500))));
        assert_eq!(l.failures(), 2);
        l.ok();
        assert!(is_down(l.failed(&status(401))), "a refused login is");
    }
}
