//! Shared HTTP client for the public APIs (Electricity Maps, Open-Meteo, ...),
//! and the helpers for downloads that must stay small.

use std::sync::OnceLock;

use anyhow::{bail, Context, Result};
use std::time::Duration;

pub fn client() -> reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            // aws-lc-rs with `prefer-post-quantum`: the hybrid X25519MLKEM768
            // key exchange is offered first, X25519 stays as the fallback.
            let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
            reqwest::Client::builder()
                .timeout(Duration::from_secs(10))
                .user_agent(concat!("rackscreen/", env!("CARGO_PKG_VERSION")))
                .build()
                .expect("reqwest client")
        })
        .clone()
}

/// The body of `resp`, read chunk by chunk and refused as soon as it is
/// larger than `max` bytes (a `Content-Length` over `max` is refused before
/// reading). `what` names the download in the error.
pub async fn read_capped(mut resp: reqwest::Response, max: usize, what: &str) -> Result<Vec<u8>> {
    let too_big = || format!("{what} is larger than {}", fmt_size(max));
    if resp.content_length().is_some_and(|n| n > max as u64) {
        bail!(too_big());
    }
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.with_context(|| format!("read {what}"))? {
        if body.len() + chunk.len() > max {
            bail!(too_big());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// `2 MB`, `20 MB`, or bytes below a megabyte.
fn fmt_size(n: usize) -> String {
    if n >= 1024 * 1024 {
        format!("{} MB", n / (1024 * 1024))
    } else {
        format!("{n} bytes")
    }
}

/// Run blocking file or decode work off the async threads.
pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .context("blocking task")
}

#[cfg(test)]
mod tests {
    /// Every TLS client here installs this provider. Hybrid post-quantum
    /// key exchange must stay its first choice, so a TLS 1.3 server that
    /// supports it negotiates it without a retry.
    #[test]
    fn tls_prefers_post_quantum_key_exchange() {
        let provider = rustls::crypto::aws_lc_rs::default_provider();
        let groups: Vec<_> = provider.kx_groups.iter().map(|g| g.name()).collect();
        assert_eq!(groups.first(), Some(&rustls::NamedGroup::X25519MLKEM768));
        assert!(
            groups.contains(&rustls::NamedGroup::X25519),
            "classical fallback"
        );
    }
}
