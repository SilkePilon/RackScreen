//! What is known about the link to every data source: up or down, why it is
//! down, and when it last had good news.

use crate::anim::Secs;
use crate::event::LinkTarget;

/// What kind of trouble a link has, so the web UI can name the setting that
/// ends it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// No answer from the address.
    Unreachable,
    /// The key, token, password or login was refused.
    Denied,
    /// It answers, but does not have what was asked for.
    NotFound,
    Other,
}

/// Why a link is down, as a sentence for people. Always made by `new`, which
/// cleans the text (`sentence`): it is shown in the web UI.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reason {
    fault: Fault,
    text: String,
}

impl Reason {
    pub fn new(fault: Fault, text: impl AsRef<str>) -> Reason {
        Reason {
            fault,
            text: sentence(text.as_ref()),
        }
    }
    pub fn fault(&self) -> Fault {
        self.fault
    }
    pub fn text(&self) -> &str {
        &self.text
    }
}

/// The longest reason, in characters.
const MAX_CHARS: usize = 160;

/// `text` as one short sentence without secrets: URLs lose their user info,
/// query string and fragment, long texts their end.
pub fn sentence(text: &str) -> String {
    let words: Vec<String> = text.split_whitespace().map(scrub).collect();
    let mut out = words.join(" ");
    if out.chars().count() > MAX_CHARS {
        let cut: String = out.chars().take(MAX_CHARS).collect();
        out = match cut.rfind(' ') {
            Some(at) => cut[..at].to_string(),
            None => cut,
        };
        out.push('…');
    }
    // `qBittorrent` keeps its small letter
    let first = out.split(' ').next().unwrap_or("");
    if !first.chars().any(char::is_uppercase) {
        let mut rest = out.chars();
        if let Some(c) = rest.next() {
            out = c.to_uppercase().chain(rest).collect();
        }
    }
    if !out.is_empty() && !out.ends_with(['.', '!', '?', '…']) {
        out = out.trim_end_matches([':', ',', ';', ' ']).to_string();
        out.push('.');
    }
    out
}

/// A configured `url` for in a sentence. Its password may hold any character,
/// also ones that should have been encoded, so the user info ends at the last
/// `@`.
pub fn address(url: &str) -> String {
    let url = url.trim();
    let (head, rest) = match url.find("://") {
        Some(at) => url.split_at(at + 3),
        None => ("", url),
    };
    let rest = rest.rsplit('@').next().unwrap_or("");
    let host = rest.split(['?', '#']).next().unwrap_or("");
    format!("{head}{}", host.trim_end_matches('/'))
}

/// One word without the parts of a URL that can hold a secret.
fn scrub(word: &str) -> String {
    let closing = word.trim_end_matches([')', ']', '>', '"', '\'', ':', ';', ',', '.', '`']);
    let (body, tail) = word.split_at(closing.len());
    let (head, rest) = match body.find("://") {
        Some(at) => body.split_at(at + 3),
        None => ("", body),
    };
    // first: a password can have the marks of a query
    let rest = if user_info(rest) {
        &rest[rest.rfind('@').map_or(0, |at| at + 1)..]
    } else {
        rest
    };
    let rest = match rest.find(['?', '#']) {
        // a question mark that ends a sentence is no query
        Some(at) if at + 1 < rest.len() => &rest[..at],
        _ => rest,
    };
    format!("{head}{rest}{tail}")
}

/// `rest` (a URL past its `://`) starts with `user@` or `user:password@`,
/// also when the password has a `/` that should have been encoded.
fn user_info(rest: &str) -> bool {
    let Some(at) = rest.find('@') else {
        return false;
    };
    let before = &rest[..at];
    let host = before.split('/').next().unwrap_or("");
    let port_or_none = match host.rsplit_once(':') {
        Some((_, port)) => !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()),
        None => true,
    };
    // `host:8080/@name` is a path, `user:pa/ss@host` is not
    !(before.contains('/') && port_or_none)
}

/// One link as last reported.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Link {
    pub up: bool,
    /// Why it is down, when the source said so.
    pub reason: Option<Reason>,
    /// When it last had good news.
    pub good_at: Option<Secs>,
}

/// Every link that reported since the start, or since it was forgotten.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Links([Option<Link>; LinkTarget::ALL.len()]);

impl Links {
    pub fn get(&self, target: LinkTarget) -> Option<&Link> {
        self.0[target as usize].as_ref()
    }

    pub fn up(&self, target: LinkTarget) -> bool {
        self.get(target).is_some_and(|l| l.up)
    }

    pub fn iter(&self) -> impl Iterator<Item = (LinkTarget, &Link)> {
        LinkTarget::ALL
            .iter()
            .filter_map(|t| self.get(*t).map(|l| (*t, l)))
    }

    pub(crate) fn set(&mut self, target: LinkTarget, up: bool, why: Option<Reason>, now: Secs) {
        let link = self.0[target as usize].get_or_insert_with(Link::default);
        link.up = up;
        link.reason = why.filter(|_| !up);
        if up {
            link.good_at = Some(now);
        }
    }

    pub(crate) fn forget(&mut self, target: LinkTarget) {
        self.0[target as usize] = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_lose_everything_that_can_be_secret() {
        let cases = [
            (
                "error sending request for url (http://admin:hunter2@jelly.lan:8096/Sessions?api_key=s3cret)",
                "Error sending request for url (http://jelly.lan:8096/Sessions).",
            ),
            (
                "GET https://api.example.com/v1?token=s3cret&x=1: timed out",
                "GET https://api.example.com/v1: timed out.",
            ),
            (
                "cannot open \"wss://s3cret@host/path#access_token=s3cret\"",
                "Cannot open \"wss://host/path\".",
            ),
            (
                "http://bob:s3c/ret@host/x refused",
                "http://host/x refused.",
            ),
            ("http://bob:s3cret@ret@host failed", "http://host failed."),
            ("connect bob:s3cret@host:21", "Connect host:21."),
            ("http://bob:s3c?r#et@host:80/x?y=1 failed", "http://host:80/x failed."),
            ("/api/queue?apikey=s3cret failed", "/api/queue failed."),
        ];
        for (text, want) in cases {
            let got = sentence(text);
            assert_eq!(got.to_lowercase(), want.to_lowercase());
            assert!(!got.contains("s3c") && !got.contains("hunter2"), "{got}");
        }
        assert_eq!(
            sentence("no video at https://www.youtube.com/@Sen/live"),
            "No video at https://www.youtube.com/@Sen/live."
        );
        assert_eq!(
            sentence("see http://host:8080/@me"),
            "See http://host:8080/@me."
        );
    }

    #[test]
    fn an_address_has_no_login() {
        for (url, want) in [
            (" http://jelly:8096/ ", "http://jelly:8096"),
            ("http://admin:pa?ss@jelly:8096", "http://jelly:8096"),
            (
                "http://bob:my pa/s@s#1@jelly/base?key=x",
                "http://jelly/base",
            ),
            ("bob:pw@jelly", "jelly"),
            ("", ""),
        ] {
            assert_eq!(address(url), want);
        }
    }

    #[test]
    fn a_reason_is_one_short_sentence() {
        assert_eq!(sentence("  went\n quiet:  "), "Went quiet.");
        assert_eq!(sentence("qBittorrent is off."), "qBittorrent is off.");
        assert_eq!(sentence("really?"), "Really?");
        assert_eq!(sentence(""), "");
        let long = sentence(&"word ".repeat(100));
        assert!(long.chars().count() <= MAX_CHARS + 1 && long.ends_with("word…"));
        let one = sentence(&"é".repeat(400));
        assert_eq!(one.chars().count(), MAX_CHARS + 1);
    }

    #[test]
    fn a_link_remembers_its_last_good_news() {
        let mut l = Links::default();
        let t = LinkTarget::Bambu;
        assert!(l.get(t).is_none() && !l.up(t));
        let why = Reason::new(Fault::Unreachable, "no answer");
        l.set(t, false, Some(why.clone()), 1.0);
        assert_eq!(l.get(t).unwrap().good_at, None);
        l.set(t, true, None, 2.0);
        assert!(l.up(t));
        l.set(t, false, Some(why.clone()), 9.0);
        let link = l.get(t).unwrap();
        assert_eq!((link.up, link.good_at), (false, Some(2.0)));
        assert_eq!(link.reason.as_ref().unwrap().text(), "No answer.");
        l.set(t, true, Some(why), 10.0);
        assert_eq!(l.get(t).unwrap().reason, None);
        assert_eq!(l.iter().count(), 1);
        l.forget(t);
        assert_eq!(l, Links::default());
    }

    #[test]
    fn targets_index_the_table() {
        for (i, t) in LinkTarget::ALL.iter().enumerate() {
            assert_eq!(*t as usize, i);
        }
    }
}
