//! NUT network protocol (`upsd`, TCP 3493): read the UPS variables, list
//! the logged-in `upsmon` clients, raise FSD. RackScreen never sends
//! `LOGIN`, so it is not counted as a client.

use std::time::Duration;

use anyhow::{bail, Context, Result};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

const TIMEOUT: Duration = Duration::from_secs(5);
/// A UPS has ~60 variables; refuse anything absurd.
const MAX_LIST: usize = 2000;

/// Discard the client after any error: the stream may be out of step.
pub struct NutClient {
    stream: BufReader<TcpStream>,
}

/// `VAR <ups> <name> "<value>"` → (name, value).
pub fn parse_var(line: &str, ups: &str) -> Option<(String, String)> {
    let rest = line
        .strip_prefix("VAR ")?
        .strip_prefix(ups)?
        .strip_prefix(' ')?;
    let (name, quoted) = rest.split_once(' ')?;
    Some((name.to_string(), unquote(quoted)?))
}

/// `CLIENT <ups> <address>` → address.
pub fn parse_client(line: &str, ups: &str) -> Option<String> {
    let addr = line
        .strip_prefix("CLIENT ")?
        .strip_prefix(ups)?
        .strip_prefix(' ')?
        .trim();
    (!addr.is_empty()).then(|| addr.to_string())
}

/// Safe to send as a bare protocol argument: non-empty, no whitespace,
/// control characters or quotes.
fn is_one_word(s: &str) -> bool {
    !s.is_empty()
        && !s
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '"')
}

fn unquote(s: &str) -> Option<String> {
    let inner = s.strip_prefix('"')?.strip_suffix('"')?;
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            out.push(chars.next()?);
        } else {
            out.push(c);
        }
    }
    Some(out)
}

impl NutClient {
    pub async fn connect(host: &str, port: u16) -> Result<NutClient> {
        let s = tokio::time::timeout(TIMEOUT, TcpStream::connect((host, port)))
            .await
            .context("upsd: connect timed out")?
            .with_context(|| format!("upsd: connect {host}:{port}"))?;
        Ok(NutClient {
            stream: BufReader::new(s),
        })
    }

    async fn send(&mut self, line: &str) -> Result<()> {
        self.stream
            .get_mut()
            .write_all(format!("{line}\n").as_bytes())
            .await
            .context("upsd: write")
    }

    async fn read_line(&mut self) -> Result<String> {
        let mut buf = String::new();
        let n = tokio::time::timeout(TIMEOUT, self.stream.read_line(&mut buf))
            .await
            .context("upsd did not answer")?
            .context("upsd: read")?;
        if n == 0 {
            bail!("upsd closed the connection");
        }
        Ok(buf.trim_end_matches(['\r', '\n']).to_string())
    }

    async fn list(&mut self, what: &str) -> Result<Vec<String>> {
        self.send(&format!("LIST {what}")).await?;
        let first = self.read_line().await?;
        if let Some(err) = first.strip_prefix("ERR ") {
            bail!("LIST {what}: {err}");
        }
        if first != format!("BEGIN LIST {what}") {
            bail!("LIST {what}: unexpected answer {first:?}");
        }
        let end = format!("END LIST {what}");
        let mut out = Vec::new();
        loop {
            let l = self.read_line().await?;
            if l == end {
                return Ok(out);
            }
            if let Some(err) = l.strip_prefix("ERR ") {
                bail!("LIST {what}: {err}");
            }
            out.push(l);
            if out.len() > MAX_LIST {
                bail!("LIST {what}: too long");
            }
        }
    }

    pub async fn vars(&mut self, ups: &str) -> Result<Vec<(String, String)>> {
        Ok(self
            .list(&format!("VAR {ups}"))
            .await?
            .iter()
            .filter_map(|l| parse_var(l, ups))
            .collect())
    }

    pub async fn clients(&mut self, ups: &str) -> Result<Vec<String>> {
        Ok(self
            .list(&format!("CLIENT {ups}"))
            .await?
            .iter()
            .filter_map(|l| parse_client(l, ups))
            .collect())
    }

    /// Log in as `user` (who needs `actions = FSD` in `upsd.users`) and set
    /// the forced-shutdown flag. Every `upsmon` watching `ups` then shuts
    /// its machine down.
    pub async fn fsd(&mut self, ups: &str, user: &str, password: &str) -> Result<()> {
        for (what, arg) in [("ups name", ups), ("user", user), ("password", password)] {
            if !is_one_word(arg) {
                bail!("FSD: {what} must be one word without quotes");
            }
        }
        for (what, line, want) in [
            ("USERNAME", format!("USERNAME {user}"), "OK"),
            ("PASSWORD", format!("PASSWORD {password}"), "OK"),
            ("FSD", format!("FSD {ups}"), "OK FSD-SET"),
        ] {
            self.send(&line).await?;
            let reply = self.read_line().await?;
            if reply.trim() != want {
                bail!("{what}: {reply}");
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::TcpListener;

    /// A one-connection upsd: each received line gets the scripted reply
    /// (or `ERR UNKNOWN-COMMAND`); every received line is recorded.
    async fn fake_upsd(
        script: Vec<(&'static str, Vec<&'static str>)>,
    ) -> (u16, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let seen2 = seen.clone();
        tokio::spawn(async move {
            let (s, _) = listener.accept().await.unwrap();
            let (r, mut w) = s.into_split();
            let mut lines = BufReader::new(r).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                seen2.lock().unwrap().push(line.clone());
                let reply = script
                    .iter()
                    .find(|(want, _)| *want == line)
                    .map(|(_, r)| r.clone())
                    .unwrap_or_else(|| vec!["ERR UNKNOWN-COMMAND"]);
                for l in reply {
                    w.write_all(format!("{l}\n").as_bytes()).await.unwrap();
                }
            }
        });
        (port, seen)
    }

    #[test]
    fn parse_lines() {
        assert_eq!(
            parse_var(r#"VAR apc battery.charge "36""#, "apc"),
            Some(("battery.charge".to_string(), "36".to_string()))
        );
        assert_eq!(
            parse_var(r#"VAR apc device.mfr "American \"Power\" C\\o""#, "apc"),
            Some((
                "device.mfr".to_string(),
                r#"American "Power" C\o"#.to_string()
            ))
        );
        assert_eq!(parse_var(r#"VAR other battery.charge "36""#, "apc"), None);
        assert_eq!(parse_var("garbage", "apc"), None);
        assert_eq!(
            parse_client("CLIENT apc 192.168.0.9", "apc"),
            Some("192.168.0.9".to_string())
        );
        assert_eq!(parse_client("CLIENT other 1.2.3.4", "apc"), None);
    }

    #[tokio::test]
    async fn vars_and_clients() {
        let (port, _) = fake_upsd(vec![
            (
                "LIST VAR apc",
                vec![
                    "BEGIN LIST VAR apc",
                    r#"VAR apc battery.charge "36""#,
                    r#"VAR apc ups.status "OB DISCHRG""#,
                    "END LIST VAR apc",
                ],
            ),
            (
                "LIST CLIENT apc",
                vec![
                    "BEGIN LIST CLIENT apc",
                    "CLIENT apc 127.0.0.1",
                    "CLIENT apc 192.168.0.9",
                    "END LIST CLIENT apc",
                ],
            ),
        ])
        .await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        let v = c.vars("apc").await.unwrap();
        assert_eq!(v.len(), 2);
        assert_eq!(v[1], ("ups.status".to_string(), "OB DISCHRG".to_string()));
        assert_eq!(
            c.clients("apc").await.unwrap(),
            vec!["127.0.0.1".to_string(), "192.168.0.9".to_string()]
        );
    }

    #[tokio::test]
    async fn list_error_is_reported() {
        let (port, _) = fake_upsd(vec![("LIST VAR nope", vec!["ERR UNKNOWN-UPS"])]).await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        let e = c.vars("nope").await.unwrap_err().to_string();
        assert!(e.contains("UNKNOWN-UPS"), "{e}");
    }

    #[tokio::test]
    async fn fsd_sends_credentials_then_fsd() {
        let (port, seen) = fake_upsd(vec![
            ("USERNAME rackscreen", vec!["OK"]),
            ("PASSWORD s3cret", vec!["OK"]),
            ("FSD apc", vec!["OK FSD-SET"]),
        ])
        .await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        c.fsd("apc", "rackscreen", "s3cret").await.unwrap();
        assert_eq!(
            *seen.lock().unwrap(),
            vec!["USERNAME rackscreen", "PASSWORD s3cret", "FSD apc"]
        );
    }

    #[tokio::test]
    async fn fsd_refused() {
        let (port, _) = fake_upsd(vec![
            ("USERNAME rackscreen", vec!["OK"]),
            ("PASSWORD wrong", vec!["OK"]),
            ("FSD apc", vec!["ERR ACCESS-DENIED"]),
        ])
        .await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        let e = c
            .fsd("apc", "rackscreen", "wrong")
            .await
            .unwrap_err()
            .to_string();
        assert!(e.contains("ACCESS-DENIED"), "{e}");
    }

    #[tokio::test]
    async fn fsd_rejects_unsafe_arguments() {
        let (port, seen) = fake_upsd(vec![]).await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        assert!(c.fsd("apc", "rackscreen", "a b").await.is_err());
        assert!(c.fsd("apc", "rackscreen", "x\nFSD other").await.is_err());
        assert!(c.fsd("apc", "", "s3cret").await.is_err());
        assert!(c.fsd("a\"pc", "rackscreen", "s3cret").await.is_err());
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(
            seen.lock().unwrap().is_empty(),
            "{:?}",
            seen.lock().unwrap()
        );
    }

    #[tokio::test]
    async fn fsd_requires_fsd_set() {
        let (port, _) = fake_upsd(vec![
            ("USERNAME rackscreen", vec!["OK"]),
            ("PASSWORD s3cret", vec!["OK"]),
            ("FSD apc", vec!["OK"]),
        ])
        .await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        let e = c
            .fsd("apc", "rackscreen", "s3cret")
            .await
            .unwrap_err()
            .to_string();
        assert!(e.contains("FSD"), "{e}");
    }

    #[tokio::test]
    async fn err_inside_a_list_is_an_error() {
        let (port, _) = fake_upsd(vec![(
            "LIST VAR apc",
            vec![
                "BEGIN LIST VAR apc",
                r#"VAR apc battery.charge "36""#,
                "ERR DATA-STALE",
                "END LIST VAR apc",
            ],
        )])
        .await;
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        let e = c.vars("apc").await.unwrap_err().to_string();
        assert!(e.contains("DATA-STALE"), "{e}");
    }

    #[tokio::test]
    async fn closed_connection_is_an_error() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (s, _) = listener.accept().await.unwrap();
            drop(s);
        });
        let mut c = NutClient::connect("127.0.0.1", port).await.unwrap();
        assert!(c.vars("apc").await.is_err());
    }
}
