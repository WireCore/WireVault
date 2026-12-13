//! Signing for the SSH agent (draft-miller-ssh-agent): public key blobs and SIGN_RESPONSE
//! signature blobs (`string algorithm || string signature`, RFC 4253/5656/8332).

use rsa::signature::{Signer, Verifier};
use ssh_key::encoding::Encode;
use ssh_key::private::KeypairData;
use ssh_key::{HashAlg, PrivateKey, PublicKey, Signature};

use super::{SshError, fingerprint, malformed};

const RSA_SHA2_256: u32 = 2;
const RSA_SHA2_512: u32 = 4;

/// The wire blob the agent lists in IDENTITIES_ANSWER and gets back in SIGN_REQUEST.
pub fn agent_public_blob(public_openssh: &str) -> Result<Vec<u8>, SshError> {
    PublicKey::from_openssh(public_openssh)
        .map_err(malformed)?
        .to_bytes()
        .map_err(malformed)
}

/// Signs `data` as OpenSSH's ssh-agent does. RSA picks the hash from `flags` (SHA-256 wins when
/// both bits are set, like OpenSSH); other keys ignore them. The parsed key zeroizes on drop.
pub fn agent_sign(private_openssh: &str, data: &[u8], flags: u32) -> Result<Vec<u8>, SshError> {
    let key = PrivateKey::from_openssh(private_openssh).map_err(malformed)?;
    if key.is_encrypted() {
        return Err(SshError::PassphraseRequired);
    }
    let signed: Result<Signature, _> = match key.key_data() {
        KeypairData::Rsa(rsa) => {
            let hash = if flags & RSA_SHA2_256 != 0 {
                Some(HashAlg::Sha256)
            } else if flags & RSA_SHA2_512 != 0 {
                Some(HashAlg::Sha512)
            } else {
                None // ssh-rsa (SHA-1), only because the client asked for it
            };
            (rsa, hash).try_sign(data)
        }
        other => other.try_sign(data),
    };
    let signature =
        signed.map_err(|_| SshError::Unsupported(key.algorithm().as_str().to_string()))?;
    signature.encode_vec().map_err(malformed)
}

/// Whether `signature` (a signature blob as in SIGN_RESPONSE) is the key `public_blob`'s over
/// `data`: the agent checks the host's signature of `session-bind@openssh.com` with it.
pub fn agent_verify(public_blob: &[u8], data: &[u8], signature: &[u8]) -> bool {
    let (Ok(key), Ok(signature)) = (
        PublicKey::from_bytes(public_blob),
        Signature::try_from(signature),
    ) else {
        return false;
    };
    key.key_data().verify(data, &signature).is_ok()
}

/// `SHA256:…` over a wire blob, as `ssh-keygen -l` prints it.
pub fn host_key_fingerprint(blob: &[u8]) -> String {
    fingerprint::sha256(blob)
}
