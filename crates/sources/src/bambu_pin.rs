//! Trust on first use for a Bambu Lab printer's own MQTT broker.
//!
//! The printer's certificate is signed by Bambu's device CA for the
//! printer's serial, not for its address, and some printers send old X.509
//! v1 certificates webpki cannot read, so it cannot be checked like a web
//! server's. Instead the SHA-256 of the certificate the printer presents on
//! the first connection is pinned (in `bambu-printer-cert.json` in the
//! state dir, by serial) and every later connection must present the very
//! same certificate. A different one is refused with an error that says how
//! to trust it again (a printer that was replaced or reset).
//!
//! The handshake signature is always checked against the presented
//! certificate's key, so a pinned certificate cannot be replayed by
//! something that does not hold the printer's private key.

use std::collections::BTreeMap;
use std::fmt;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::{Context, Result};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, WebPkiSupportedAlgorithms};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{
    CertificateError, DigitallySignedStruct, OtherError, PeerMisbehaved, SignatureScheme,
};
use sha2::{Digest, Sha256};

/// The SHA-256 of a certificate's DER encoding.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Fingerprint(pub [u8; 32]);

impl Fingerprint {
    pub fn of(cert: &[u8]) -> Self {
        Self(Sha256::digest(cert).into())
    }

    /// 64 lowercase hex digits.
    pub fn parse(hex: &str) -> Option<Self> {
        let hex = hex.trim();
        if hex.len() != 64 || !hex.is_ascii() {
            return None;
        }
        let mut out = [0u8; 32];
        for (i, b) in out.iter_mut().enumerate() {
            *b = u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).ok()?;
        }
        Some(Self(out))
    }
}

impl fmt::Display for Fingerprint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|b| write!(f, "{b:02x}"))
    }
}

impl fmt::Debug for Fingerprint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Fingerprint({self})")
    }
}

// ---- the pin file ----------------------------------------------------------

/// `<state>/rackscreen/bambu-printer-cert.json`, next to the cloud login.
pub fn pin_path_in(state_dir: &Path) -> PathBuf {
    state_dir.join("rackscreen").join("bambu-printer-cert.json")
}

fn read_pins(path: &Path) -> Result<BTreeMap<String, String>> {
    match std::fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).with_context(|| {
            format!(
                "{} is not a printer certificate pin file; delete it to trust the printer again",
                path.display()
            )
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(e).with_context(|| format!("read {}", path.display())),
    }
}

/// The pinned certificate of the printer `serial`; `None` before the first
/// connection. A file that cannot be read is an error, not a fresh start:
/// a pin is never dropped silently.
pub fn read_pin(path: &Path, serial: &str) -> Result<Option<Fingerprint>> {
    match read_pins(path)?.get(serial) {
        None => Ok(None),
        Some(hex) => Fingerprint::parse(hex).map(Some).with_context(|| {
            format!(
                "the pin for {serial} in {} is not a SHA-256; delete it to trust the printer again",
                path.display()
            )
        }),
    }
}

/// Pin `fp` for `serial`, keeping the other printers' pins.
pub fn save_pin(path: &Path, serial: &str, fp: Fingerprint) -> Result<()> {
    use crate::owned_fs::{create_dir_all_owned_mode, write_new_owned};
    let mut pins = read_pins(path)?;
    pins.insert(serial.to_string(), fp.to_string());
    let dir = path.parent().context("pin path has no parent")?;
    create_dir_all_owned_mode(dir, 0o700, None)?;
    write_new_owned(
        path,
        &path.with_extension("json.tmp"),
        serde_json::to_string_pretty(&pins)?.as_bytes(),
        0o600,
        None,
    )
}

// ---- the verifier ----------------------------------------------------------

/// The printer presented another certificate than the pinned one.
#[derive(Clone, Copy, Debug)]
pub struct CertChanged {
    pub pinned: Fingerprint,
    pub presented: Fingerprint,
}

impl fmt::Display for CertChanged {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "the printer's certificate changed (pinned sha256 {}, presented sha256 {})",
            self.pinned, self.presented
        )
    }
}

impl std::error::Error for CertChanged {}

/// The `CertChanged` inside a failed handshake, if that is why it failed.
pub fn cert_changed(e: &std::io::Error) -> Option<&CertChanged> {
    match e.get_ref()?.downcast_ref::<rustls::Error>()? {
        rustls::Error::InvalidCertificate(CertificateError::Other(OtherError(inner))) => {
            let inner: &(dyn std::error::Error + 'static) = &**inner;
            inner.downcast_ref::<CertChanged>()
        }
        _ => None,
    }
}

/// Accepts exactly the certificate whose fingerprint is `pinned`, or, on the
/// first connection (`None`), whatever the printer presents (the caller pins
/// it once the printer accepted the access code). The server name is not
/// checked: the certificate names the serial, not the address.
#[derive(Debug)]
pub struct PinnedCert {
    algs: WebPkiSupportedAlgorithms,
    pinned: Option<Fingerprint>,
}

impl PinnedCert {
    pub fn new(provider: &CryptoProvider, pinned: Option<Fingerprint>) -> Self {
        Self {
            algs: provider.signature_verification_algorithms,
            pinned,
        }
    }
}

impl ServerCertVerifier for PinnedCert {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let presented = Fingerprint::of(end_entity);
        match self.pinned {
            Some(pinned) if pinned != presented => Err(rustls::Error::InvalidCertificate(
                CertificateError::Other(OtherError(Arc::new(CertChanged { pinned, presented }))),
            )),
            _ => Ok(ServerCertVerified::assertion()),
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_signature(
            &self.algs,
            message,
            cert,
            dss.scheme,
            dss.signature(),
            false,
        )
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_signature(&self.algs, message, cert, dss.scheme, dss.signature(), true)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algs.supported_schemes()
    }
}

/// RFC 8446 4.2.3, as rustls checks it: no SHA-1 or older hashes, no
/// RSA PKCS#1, DSA or anonymous signatures in TLS 1.3.
fn allowed_in_tls13(scheme: SignatureScheme) -> bool {
    let [hash, sign] = scheme.to_array();
    !matches!(hash, 0..=3) && !matches!(sign, 0..=2)
}

/// What rustls's own `verify_tls1{2,3}_signature` do, with the key read by
/// `cert_public_key` instead of webpki, which refuses v1 certificates.
fn verify_signature(
    algs: &WebPkiSupportedAlgorithms,
    message: &[u8],
    cert: &CertificateDer<'_>,
    scheme: SignatureScheme,
    signature: &[u8],
    tls13: bool,
) -> Result<HandshakeSignatureValid, rustls::Error> {
    if tls13 && !allowed_in_tls13(scheme) {
        return Err(PeerMisbehaved::SignedHandshakeWithUnadvertisedSigScheme.into());
    }
    let candidates = algs
        .mapping
        .iter()
        .find(|(s, _)| *s == scheme)
        .map(|(_, a)| *a)
        .ok_or(PeerMisbehaved::SignedHandshakeWithUnadvertisedSigScheme)?;
    // TLS 1.3 schemes name the curve too: only the first algorithm fits.
    let candidates = if tls13 {
        &candidates[..candidates.len().min(1)]
    } else {
        candidates
    };
    let (alg_id, key) = cert_public_key(cert).ok_or(rustls::Error::InvalidCertificate(
        CertificateError::BadEncoding,
    ))?;
    let alg = candidates
        .iter()
        .find(|a| a.public_key_alg_id().as_ref() == alg_id)
        .ok_or(rustls::Error::InvalidCertificate(
            CertificateError::BadSignature,
        ))?;
    alg.verify_signature(key, message, signature)
        .map(|()| HandshakeSignatureValid::assertion())
        .map_err(|_| rustls::Error::InvalidCertificate(CertificateError::BadSignature))
}

// ---- just enough DER ---------------------------------------------------------

/// The first DER element of `der`: its tag, its contents and what follows.
fn der_next(der: &[u8]) -> Option<(u8, &[u8], &[u8])> {
    let (&tag, rest) = der.split_first()?;
    let (&first, rest) = rest.split_first()?;
    let (len, rest) = if first < 0x80 {
        (first as usize, rest)
    } else {
        let n = (first & 0x7f) as usize;
        if n == 0 || n > 4 || rest.len() < n {
            return None;
        }
        let len = rest[..n]
            .iter()
            .fold(0usize, |acc, &b| (acc << 8) | b as usize);
        (len, &rest[n..])
    };
    (rest.len() >= len).then(|| (tag, &rest[..len], &rest[len..]))
}

/// The subject public key of an X.509 certificate, v1 or v3: the contents of
/// its AlgorithmIdentifier (as `public_key_alg_id` gives them) and the key.
pub fn cert_public_key(cert: &[u8]) -> Option<(&[u8], &[u8])> {
    const SEQUENCE: u8 = 0x30;
    let (SEQUENCE, cert, _) = der_next(cert)? else {
        return None;
    };
    let (SEQUENCE, mut tbs, _) = der_next(cert)? else {
        return None;
    };
    // `[0] EXPLICIT Version`: absent in a v1 certificate.
    if tbs.first() == Some(&0xA0) {
        tbs = der_next(tbs)?.2;
    }
    // serialNumber, signature, issuer, validity, subject
    for _ in 0..5 {
        tbs = der_next(tbs)?.2;
    }
    let (SEQUENCE, spki, _) = der_next(tbs)? else {
        return None;
    };
    let (SEQUENCE, alg_id, rest) = der_next(spki)? else {
        return None;
    };
    let (0x03, bits, _) = der_next(rest)? else {
        return None;
    };
    // a BIT STRING of whole bytes
    let (0, key) = bits.split_first()? else {
        return None;
    };
    Some((alg_id, key))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn der(tag: u8, contents: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        let n = contents.len();
        if n < 0x80 {
            out.push(n as u8);
        } else {
            let bytes: Vec<u8> = n
                .to_be_bytes()
                .into_iter()
                .skip_while(|b| *b == 0)
                .collect();
            out.push(0x80 | bytes.len() as u8);
            out.extend(bytes);
        }
        out.extend_from_slice(contents);
        out
    }

    #[test]
    fn fingerprints_print_and_parse_as_hex() {
        let fp = Fingerprint::of(b"hello");
        let hex = fp.to_string();
        assert_eq!(
            hex,
            "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
        );
        assert_eq!(Fingerprint::parse(&hex), Some(fp));
        assert_eq!(Fingerprint::parse(&hex.to_uppercase()), Some(fp));
        assert_eq!(Fingerprint::parse("abc"), None);
        assert_eq!(Fingerprint::parse(&"g".repeat(64)), None);
        assert_eq!(Fingerprint::parse(&"é".repeat(32)), None);
    }

    #[test]
    fn pins_are_kept_per_serial() {
        let dir = tempfile::tempdir().unwrap();
        let path = pin_path_in(dir.path());
        assert_eq!(read_pin(&path, "S1").unwrap(), None, "no file yet");
        let (a, b) = (Fingerprint::of(b"a"), Fingerprint::of(b"b"));
        save_pin(&path, "S1", a).unwrap();
        save_pin(&path, "S2", b).unwrap();
        assert_eq!(read_pin(&path, "S1").unwrap(), Some(a));
        assert_eq!(read_pin(&path, "S2").unwrap(), Some(b));
        assert_eq!(read_pin(&path, "S3").unwrap(), None);
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_broken_pin_file_is_an_error_not_a_fresh_start() {
        let dir = tempfile::tempdir().unwrap();
        let path = pin_path_in(dir.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "not json").unwrap();
        let e = format!("{:#}", read_pin(&path, "S1").unwrap_err());
        assert!(e.contains("delete it to trust the printer again"), "{e}");
        std::fs::write(&path, r#"{"S1": "nope"}"#).unwrap();
        let e = format!("{:#}", read_pin(&path, "S1").unwrap_err());
        assert!(e.contains("is not a SHA-256"), "{e}");
        // An unreadable file is not overwritten (it may hold other pins).
        std::fs::write(&path, "not json").unwrap();
        assert!(save_pin(&path, "S1", Fingerprint::of(b"a")).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "not json");
    }

    #[test]
    fn the_public_key_is_found_in_v3_and_v1_certificates() {
        let key = rcgen::KeyPair::generate().unwrap();
        let v3 = rcgen::CertificateParams::new(vec!["01P00A000000000".into()])
            .unwrap()
            .self_signed(&key)
            .unwrap();
        let (alg_id, pk) = cert_public_key(v3.der()).expect("v3");
        assert_eq!(pk, key.public_key_raw());
        assert_eq!(alg_id, rustls::pki_types::alg_id::ECDSA_P256.as_ref());

        // The same key in a v1 certificate: no version, no extensions.
        let (_, cert, _) = der_next(v3.der()).unwrap();
        let (_, tbs, after_tbs) = der_next(cert).unwrap();
        let mut fields = der_next(tbs).unwrap().2; // skip the version
        let mut v1_tbs = Vec::new();
        for _ in 0..6 {
            let (tag, contents, rest) = der_next(fields).unwrap();
            v1_tbs.extend(der(tag, contents));
            fields = rest;
        }
        let mut v1 = der(0x30, &v1_tbs);
        v1.extend_from_slice(after_tbs);
        let v1 = der(0x30, &v1);
        assert_eq!(cert_public_key(&v1), Some((alg_id, pk)));

        assert_eq!(cert_public_key(b""), None);
        assert_eq!(cert_public_key(&v3.der()[..40]), None, "truncated");
        assert_eq!(cert_public_key(&der(0x30, &[0x30, 0x81])), None);
    }

    #[test]
    fn only_the_pinned_certificate_is_accepted() {
        let provider = rustls::crypto::aws_lc_rs::default_provider();
        let cert = CertificateDer::from(&b"printer"[..]);
        let name = ServerName::try_from("192.168.1.5").unwrap();
        let check = |pin| {
            PinnedCert::new(&provider, pin).verify_server_cert(
                &cert,
                &[],
                &name,
                &[],
                UnixTime::now(),
            )
        };
        assert!(check(None).is_ok(), "first use");
        assert!(check(Some(Fingerprint::of(b"printer"))).is_ok());
        let e = check(Some(Fingerprint::of(b"other"))).unwrap_err();
        let io = std::io::Error::new(std::io::ErrorKind::InvalidData, e);
        let changed = cert_changed(&io).expect("a CertChanged");
        assert_eq!(changed.pinned, Fingerprint::of(b"other"));
        assert_eq!(changed.presented, Fingerprint::of(b"printer"));
        assert!(cert_changed(&std::io::Error::other("x")).is_none());
    }

    #[test]
    fn a_handshake_signature_must_be_made_with_the_certificates_key() {
        let provider = rustls::crypto::aws_lc_rs::default_provider();
        let algs = provider.signature_verification_algorithms;
        let key = rcgen::KeyPair::generate().unwrap();
        let cert = rcgen::CertificateParams::new(vec!["printer".into()])
            .unwrap()
            .self_signed(&key)
            .unwrap();
        let cert = cert.der().clone();
        let scheme = SignatureScheme::ECDSA_NISTP256_SHA256;
        let sign = |k: &rcgen::KeyPair, msg: &[u8]| {
            let der = rustls::pki_types::PrivateKeyDer::try_from(k.serialize_der()).unwrap();
            rustls::crypto::aws_lc_rs::sign::any_ecdsa_type(&der)
                .unwrap()
                .choose_scheme(&[scheme])
                .unwrap()
                .sign(msg)
                .unwrap()
        };
        let check = |msg: &[u8], sig: &[u8], tls13| {
            verify_signature(&algs, msg, &cert, scheme, sig, tls13).is_ok()
        };
        // The certificate's own key.
        let good = sign(&key, b"handshake");
        assert!(check(b"handshake", &good, true));
        assert!(check(b"handshake", &good, false));
        assert!(!check(b"tampered", &good, true));
        // Another key: a replayed certificate without its private key.
        let other = sign(&rcgen::KeyPair::generate().unwrap(), b"handshake");
        assert!(!check(b"handshake", &other, true));
        assert!(!check(b"handshake", &other, false));
        // RSA PKCS#1 is TLS 1.2 only, and this key is not RSA anyway.
        let rsa = SignatureScheme::RSA_PKCS1_SHA256;
        assert!(verify_signature(&algs, b"handshake", &cert, rsa, &good, true).is_err());
        assert!(verify_signature(&algs, b"handshake", &cert, rsa, &good, false).is_err());
    }
}
