use std::net::{IpAddr, Ipv4Addr};
use std::sync::Arc;

use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{self, CryptoProvider};
use rustls::pki_types::{CertificateDer, ServerName, UnixTime};
use rustls::{CertificateError, ClientConfig, DigitallySignedStruct, Error, SignatureScheme};

use crate::LcuError;

pub const HOST: Ipv4Addr = Ipv4Addr::LOCALHOST;

pub fn config() -> Result<ClientConfig, LcuError> {
    let provider = Arc::new(crypto::aws_lc_rs::default_provider());
    let config = ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .map_err(|_| LcuError::Tls)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(LocalOnly(provider)))
        .with_no_client_auth();
    Ok(config)
}

/// The client signs its own certificate, so there is nothing to check it against. That is only
/// acceptable on this PC: any other address is refused, whatever certificate it has.
#[derive(Debug)]
struct LocalOnly(Arc<CryptoProvider>);

impl ServerCertVerifier for LocalOnly {
    fn verify_server_cert(
        &self,
        _certificate: &CertificateDer<'_>,
        _others: &[CertificateDer<'_>],
        name: &ServerName<'_>,
        _ocsp: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        if *name == ServerName::from(IpAddr::V4(HOST)) {
            Ok(ServerCertVerified::assertion())
        } else {
            Err(CertificateError::NotValidForName.into())
        }
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        let known = &self.0.signature_verification_algorithms;
        crypto::verify_tls12_signature(message, certificate, signature, known)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signature: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        let known = &self.0.signature_verification_algorithms;
        crypto::verify_tls13_signature(message, certificate, signature, known)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_this_pc_may_use_its_own_certificate() {
        let verifier = LocalOnly(Arc::new(crypto::aws_lc_rs::default_provider()));
        let certificate = CertificateDer::from(vec![0]);
        let trusts = |name: &str| {
            let name = ServerName::try_from(name).unwrap();
            let now = UnixTime::now();
            verifier
                .verify_server_cert(&certificate, &[], &name, &[], now)
                .is_ok()
        };
        assert!(trusts("127.0.0.1"));
        for other in [
            "127.0.0.2",
            "192.168.1.10",
            "::1",
            "localhost",
            "example.com",
        ] {
            assert!(!trusts(other), "{other}");
        }
    }
}
