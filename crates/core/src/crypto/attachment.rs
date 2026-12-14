//! Item attachments. Each file gets its own random file key and is a block
//! stream ([`super::block`], kind `Attachment`, the attachment id). The file
//! key, name, size and type are sealed with the item key, bound to
//! `aad::attachment(item_id, attachment_id)`, as the JSON
//! `{"key":"<file key b64url>","name":…,"size":…,"mime":…}`.
//! An item key rotation reseals only this metadata; the file stays as it is.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::{KEY_LEN, NONCE_LEN, Secret32, aad, open, random_array, seal, seal_with_nonce};
use crate::CoreError;

pub struct AttachmentMeta {
    pub file_key: Secret32,
    pub name: String,
    pub size: u64,
    pub mime: String,
}

/// The sealed JSON; unknown fields are ignored on open and kept by a reseal.
#[derive(Serialize, Deserialize)]
struct MetaJson {
    key: Zeroizing<String>,
    name: String,
    size: u64,
    mime: String,
}

pub fn seal_attachment_meta(
    item_key: &[u8; KEY_LEN],
    item_id: &str,
    attachment_id: &str,
    meta: &AttachmentMeta,
) -> Result<String, CoreError> {
    seal_attachment_meta_with(item_key, item_id, attachment_id, meta, &random_array()?)
}

pub(crate) fn seal_attachment_meta_with(
    item_key: &[u8; KEY_LEN],
    item_id: &str,
    attachment_id: &str,
    meta: &AttachmentMeta,
    nonce: &[u8; NONCE_LEN],
) -> Result<String, CoreError> {
    let json = Zeroizing::new(
        serde_json::to_vec(&MetaJson {
            key: Zeroizing::new(B64.encode(*meta.file_key)),
            name: meta.name.clone(),
            size: meta.size,
            mime: meta.mime.clone(),
        })
        .map_err(|_| CoreError::InvalidInput)?,
    );
    Ok(seal_with_nonce(
        item_key,
        nonce,
        &json,
        &aad::attachment(item_id, attachment_id),
    ))
}

/// Another item key, item or attachment is `Decrypt`; a sealed text that is
/// not the metadata JSON is `InvalidEnvelope`.
pub fn open_attachment_meta(
    item_key: &[u8; KEY_LEN],
    envelope: &str,
    item_id: &str,
    attachment_id: &str,
) -> Result<AttachmentMeta, CoreError> {
    let plain = open(item_key, envelope, &aad::attachment(item_id, attachment_id))?;
    let m: MetaJson = serde_json::from_slice(&plain).map_err(|_| CoreError::InvalidEnvelope)?;
    let key = Zeroizing::new(
        B64.decode(m.key.as_bytes())
            .map_err(|_| CoreError::InvalidEnvelope)?,
    );
    let file_key: [u8; KEY_LEN] = key
        .as_slice()
        .try_into()
        .map_err(|_| CoreError::KeyLength)?;
    Ok(AttachmentMeta {
        file_key: Zeroizing::new(file_key),
        name: m.name,
        size: m.size,
        mime: m.mime,
    })
}

/// Moves the metadata from the old item key to the new one (item key
/// rotation); the plaintext only lives in `Zeroizing`.
pub fn reseal_attachment_meta(
    old_item_key: &[u8; KEY_LEN],
    new_item_key: &[u8; KEY_LEN],
    envelope: &str,
    item_id: &str,
    attachment_id: &str,
) -> Result<String, CoreError> {
    let bound = aad::attachment(item_id, attachment_id);
    let plain = open(old_item_key, envelope, &bound)?;
    seal(new_item_key, &plain, &bound)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::random_key;

    fn meta() -> AttachmentMeta {
        AttachmentMeta {
            file_key: random_key().unwrap(),
            name: "a.pdf".into(),
            size: 3,
            mime: "application/pdf".into(),
        }
    }

    #[test]
    fn roundtrip_binding_and_reseal() {
        let (old, new) = (random_key().unwrap(), random_key().unwrap());
        let m = meta();
        let e = seal_attachment_meta(&old, "i1", "a1", &m).unwrap();
        let got = open_attachment_meta(&old, &e, "i1", "a1").unwrap();
        assert_eq!(*got.file_key, *m.file_key);
        assert_eq!((got.name.as_str(), got.size), ("a.pdf", 3));
        for (i, a) in [("i2", "a1"), ("i1", "a2")] {
            assert_eq!(
                open_attachment_meta(&old, &e, i, a).err(),
                Some(CoreError::Decrypt)
            );
        }
        let moved = reseal_attachment_meta(&old, &new, &e, "i1", "a1").unwrap();
        assert_eq!(
            *open_attachment_meta(&new, &moved, "i1", "a1")
                .unwrap()
                .file_key,
            *m.file_key
        );
        assert_eq!(
            open_attachment_meta(&old, &moved, "i1", "a1").err(),
            Some(CoreError::Decrypt)
        );
    }

    #[test]
    fn sealed_text_that_is_no_meta_is_invalid_envelope() {
        let k = random_key().unwrap();
        let bound = aad::attachment("i1", "a1");
        for (text, want) in [
            (&b"{}"[..], CoreError::InvalidEnvelope),
            (
                br#"{"key":"AAAA","name":"","size":0,"mime":""}"#,
                CoreError::KeyLength,
            ),
        ] {
            let e = seal(&k, text, &bound).unwrap();
            assert_eq!(open_attachment_meta(&k, &e, "i1", "a1").err(), Some(want));
        }
    }
}
