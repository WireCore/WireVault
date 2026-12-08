//! OpenSSH private keys, public keys and certificates via the `ssh-key` crate.

use ssh_key::{Certificate, Error, PrivateKey, PublicKey};

use super::{SshError, malformed};

pub fn private(text: &str, passphrase: Option<&str>) -> Result<PrivateKey, SshError> {
    let key = PrivateKey::from_openssh(text).map_err(malformed)?;
    if !key.is_encrypted() {
        return Ok(key);
    }
    let pass = passphrase.ok_or(SshError::PassphraseRequired)?;
    key.decrypt(pass).map_err(|e| match e {
        // A wrong key makes the check integers (or the AEAD tag) fail.
        Error::Crypto | Error::Decrypted => SshError::WrongPassphrase,
        other => malformed(other),
    })
}

pub fn public(text: &str) -> Result<PublicKey, SshError> {
    PublicKey::from_openssh(text).map_err(malformed)
}

pub fn certificate(text: &str) -> Result<Certificate, SshError> {
    Certificate::from_openssh(text).map_err(malformed)
}
