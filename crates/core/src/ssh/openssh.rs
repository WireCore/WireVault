//! OpenSSH private keys, public keys and certificates via the `ssh-key` crate.

use ssh_key::{Certificate, Error, Kdf, PrivateKey, PublicKey};

use super::{SshError, malformed};

// The rounds come from the file, so cap them before deriving (ssh-keygen default is 16).
const MAX_BCRYPT_ROUNDS: u32 = 1024;

pub fn private(text: &str, passphrase: Option<&str>) -> Result<PrivateKey, SshError> {
    let key = PrivateKey::from_openssh(text).map_err(malformed)?;
    if !key.is_encrypted() {
        return Ok(key);
    }
    let pass = passphrase.ok_or(SshError::PassphraseRequired)?;
    if matches!(key.kdf(), Kdf::Bcrypt { rounds, .. } if *rounds > MAX_BCRYPT_ROUNDS) {
        return Err(SshError::Unsupported("kdf parameters too large".into()));
    }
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
