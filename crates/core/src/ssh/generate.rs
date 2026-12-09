//! SSH key generation. The result goes through the same normalisation as an import.

use getrandom::SysRng;
use rand_core::UnwrapErr;
use ssh_key::{
    Algorithm, EcdsaCurve, PrivateKey,
    private::{KeypairData, RsaKeypair},
};

use super::{SourceFormat, SshKey, private};
use crate::CoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SshGenerateKind {
    Ed25519,
    Rsa3072,
    Rsa4096,
    Ecdsa256,
    Ecdsa384,
    Ecdsa521,
}

pub fn generate(kind: SshGenerateKind, comment: &str) -> Result<SshKey, CoreError> {
    let mut rng = UnwrapErr(SysRng);
    let fail = |_| CoreError::SshGenerate;
    let mut key = match kind {
        SshGenerateKind::Ed25519 => PrivateKey::random(&mut rng, Algorithm::Ed25519),
        SshGenerateKind::Rsa3072 | SshGenerateKind::Rsa4096 => {
            let bits = if kind == SshGenerateKind::Rsa3072 {
                3072
            } else {
                4096
            };
            RsaKeypair::random(&mut rng, bits)
                .and_then(|k| PrivateKey::new(KeypairData::Rsa(k), ""))
        }
        SshGenerateKind::Ecdsa256 => ecdsa(&mut rng, EcdsaCurve::NistP256),
        SshGenerateKind::Ecdsa384 => ecdsa(&mut rng, EcdsaCurve::NistP384),
        SshGenerateKind::Ecdsa521 => ecdsa(&mut rng, EcdsaCurve::NistP521),
    }
    .map_err(fail)?;
    key.set_comment(comment);
    private(&key, SourceFormat::OpenSsh).map_err(|_| CoreError::SshGenerate)
}

fn ecdsa(rng: &mut UnwrapErr<SysRng>, curve: EcdsaCurve) -> ssh_key::Result<PrivateKey> {
    PrivateKey::random(rng, Algorithm::Ecdsa { curve })
}
