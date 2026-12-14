//! Sealed files (Send files and texts, Reverse Send submissions, item
//! attachments) as a stream of blocks. The server stores the stream as
//! opaque bytes.
//!
//! Wire format: the plaintext is cut into blocks of [`BLOCK_SIZE`] (1 MiB)
//! bytes; every block but the last holds exactly 1 MiB, the last one 1 to
//! 1 MiB bytes (0 only when it is the only block: an empty file). Each block
//! is sealed on its own and the sealed blocks are concatenated:
//!
//! ```text
//! block    = nonce (24 bytes, random) || XChaCha20-Poly1305 ciphertext || tag (16 bytes)
//! aad      = aad::file_block(kind, object_id, index, last)
//! stream   = block_0 || block_1 || ... || block_n
//! ```
//!
//! So every block but the last is exactly [`SEALED_BLOCK_SIZE`] bytes, and a
//! reader splits the stream at that size. Block `i` is opened with index `i`
//! and `last` = "the stream ends after it". A reordered, duplicated or
//! missing block fails on its index; a stream cut after any block fails
//! because that block was sealed with `last` = false; a block appended after
//! the real last one fails because the real last one is then opened with
//! `last` = false.

use zeroize::Zeroizing;

use super::aead::{TAG_LEN, open_raw, seal_raw};
use super::{KEY_LEN, NONCE_LEN, aad, random_array};
use crate::CoreError;

/// Plaintext bytes per block.
pub const BLOCK_SIZE: usize = 1 << 20;
/// Bytes of a sealed full block: nonce, ciphertext and tag.
pub const SEALED_BLOCK_SIZE: usize = NONCE_LEN + BLOCK_SIZE + TAG_LEN;

/// What a sealed file belongs to; part of every block's AAD. A Reverse Send
/// submission is sealed like a Send, bound to the request id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockKind {
    Send,
    Attachment,
}

impl BlockKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Send => "send",
            Self::Attachment => "attachment",
        }
    }
}

/// Whether a block of `len` plaintext bytes may sit at `index` with `last`.
fn valid_len(len: usize, index: u32, last: bool) -> bool {
    if last {
        len <= BLOCK_SIZE && (len > 0 || index == 0)
    } else {
        len == BLOCK_SIZE
    }
}

pub(crate) fn seal_block_with_nonce(
    key: &[u8; KEY_LEN],
    kind: BlockKind,
    object_id: &str,
    index: u32,
    last: bool,
    nonce: &[u8; NONCE_LEN],
    plaintext: &[u8],
) -> Result<Vec<u8>, CoreError> {
    if !valid_len(plaintext.len(), index, last) {
        return Err(CoreError::InvalidInput);
    }
    let ct = seal_raw(
        key,
        nonce,
        plaintext,
        &aad::file_block(kind, object_id, index, last),
    );
    let mut out = Vec::with_capacity(NONCE_LEN + ct.len());
    out.extend_from_slice(nonce);
    out.extend_from_slice(&ct);
    Ok(out)
}

/// Seals block `index` with a fresh nonce. `InvalidInput` unless a non-last
/// block holds exactly [`BLOCK_SIZE`] bytes and a last block 1 to
/// [`BLOCK_SIZE`] (0 only at index 0).
pub fn seal_block(
    key: &[u8; KEY_LEN],
    kind: BlockKind,
    object_id: &str,
    index: u32,
    last: bool,
    plaintext: &[u8],
) -> Result<Vec<u8>, CoreError> {
    seal_block_with_nonce(
        key,
        kind,
        object_id,
        index,
        last,
        &random_array()?,
        plaintext,
    )
}

/// Opens block `index`; `last` says whether the stream ends after it. A
/// block of impossible length is `InvalidEnvelope`; another key, kind, id,
/// index or `last` is `Decrypt`.
pub fn open_block(
    key: &[u8; KEY_LEN],
    kind: BlockKind,
    object_id: &str,
    index: u32,
    last: bool,
    block: &[u8],
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    let len = block
        .len()
        .checked_sub(NONCE_LEN + TAG_LEN)
        .ok_or(CoreError::InvalidEnvelope)?;
    if !valid_len(len, index, last) {
        return Err(CoreError::InvalidEnvelope);
    }
    let (nonce, ct) = block.split_at(NONCE_LEN);
    let nonce: &[u8; NONCE_LEN] = nonce.try_into().expect("split at NONCE_LEN");
    open_raw(
        key,
        nonce,
        ct,
        &aad::file_block(kind, object_id, index, last),
    )
    .map(Zeroizing::new)
}

/// The whole stream of a small file at once; see the module docs.
pub fn seal_blocks(
    key: &[u8; KEY_LEN],
    kind: BlockKind,
    object_id: &str,
    plaintext: &[u8],
) -> Result<Vec<u8>, CoreError> {
    let count = plaintext.len().div_ceil(BLOCK_SIZE).max(1);
    let mut out = Vec::with_capacity(count * SEALED_BLOCK_SIZE);
    for i in 0..count {
        let end = plaintext.len().min((i + 1) * BLOCK_SIZE);
        let index = u32::try_from(i).map_err(|_| CoreError::InvalidInput)?;
        out.extend_from_slice(&seal_block(
            key,
            kind,
            object_id,
            index,
            i + 1 == count,
            &plaintext[i * BLOCK_SIZE..end],
        )?);
    }
    Ok(out)
}

/// Opens a whole stream; an empty stream is `InvalidEnvelope`.
pub fn open_blocks(
    key: &[u8; KEY_LEN],
    kind: BlockKind,
    object_id: &str,
    stream: &[u8],
) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    if stream.is_empty() {
        return Err(CoreError::InvalidEnvelope);
    }
    let count = stream.len().div_ceil(SEALED_BLOCK_SIZE);
    // Sized up front, so no reallocation leaves plaintext behind.
    let mut out = Zeroizing::new(Vec::with_capacity(stream.len()));
    for (i, block) in stream.chunks(SEALED_BLOCK_SIZE).enumerate() {
        let index = u32::try_from(i).map_err(|_| CoreError::InvalidEnvelope)?;
        out.extend_from_slice(&open_block(
            key,
            kind,
            object_id,
            index,
            i + 1 == count,
            block,
        )?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::random_key;

    const K: BlockKind = BlockKind::Send;

    fn data(len: usize) -> Vec<u8> {
        (0..len).map(|i| (i % 251) as u8).collect()
    }

    #[test]
    fn roundtrip_at_the_block_boundaries() {
        let key = random_key().unwrap();
        for len in [
            0,
            1,
            BLOCK_SIZE - 1,
            BLOCK_SIZE,
            BLOCK_SIZE + 1,
            2 * BLOCK_SIZE,
        ] {
            let plain = data(len);
            let stream = seal_blocks(&key, K, "s1", &plain).unwrap();
            let blocks = len.div_ceil(BLOCK_SIZE).max(1);
            assert_eq!(stream.len(), len + blocks * (NONCE_LEN + TAG_LEN));
            assert_eq!(*open_blocks(&key, K, "s1", &stream).unwrap(), plain);
        }
    }

    #[test]
    fn reordered_missing_duplicated_appended_and_cut_streams_fail() {
        let key = random_key().unwrap();
        let stream = seal_blocks(&key, K, "s1", &data(2 * BLOCK_SIZE + 5)).unwrap();
        let b: Vec<&[u8]> = stream.chunks(SEALED_BLOCK_SIZE).collect();
        assert_eq!(b.len(), 3);
        let bad = [
            [b[1], b[0], b[2]].concat(),
            [b[0], b[2]].concat(),
            [b[0], b[0], b[1], b[2]].concat(),
            [b[0], b[1], b[2], b[2]].concat(),
            [b[0], b[1]].concat(),
            b[0].to_vec(),
        ];
        for s in &bad {
            assert_eq!(
                open_blocks(&key, K, "s1", s).unwrap_err(),
                CoreError::Decrypt
            );
        }
        // A block of another stream at the right place.
        let other = seal_blocks(&key, K, "s2", &data(2 * BLOCK_SIZE + 5)).unwrap();
        let mixed = [b[0], &other[SEALED_BLOCK_SIZE..2 * SEALED_BLOCK_SIZE], b[2]].concat();
        assert_eq!(
            open_blocks(&key, K, "s1", &mixed).unwrap_err(),
            CoreError::Decrypt
        );
        // Cut inside a block.
        assert_eq!(
            open_blocks(&key, K, "s1", &stream[..stream.len() - 1]).unwrap_err(),
            CoreError::Decrypt
        );
    }

    #[test]
    fn kind_and_id_bind_the_blocks() {
        let key = random_key().unwrap();
        let stream = seal_blocks(&key, K, "x", b"hi").unwrap();
        for (kind, id) in [(BlockKind::Attachment, "x"), (K, "y")] {
            assert_eq!(
                open_blocks(&key, kind, id, &stream).unwrap_err(),
                CoreError::Decrypt
            );
        }
    }

    #[test]
    fn lengths_outside_the_format_are_refused() {
        let key = random_key().unwrap();
        // A short non-last block, an empty last block after the first, an oversized block.
        assert_eq!(
            seal_block(&key, K, "x", 0, false, b"a").unwrap_err(),
            CoreError::InvalidInput
        );
        assert_eq!(
            seal_block(&key, K, "x", 1, true, b"").unwrap_err(),
            CoreError::InvalidInput
        );
        assert_eq!(
            seal_block(&key, K, "x", 0, true, &data(BLOCK_SIZE + 1)).unwrap_err(),
            CoreError::InvalidInput
        );
        assert!(seal_block(&key, K, "x", 0, true, b"").is_ok());
        assert_eq!(
            open_blocks(&key, K, "x", &[]).unwrap_err(),
            CoreError::InvalidEnvelope
        );
        assert_eq!(
            open_block(&key, K, "x", 0, true, &[0; NONCE_LEN + TAG_LEN - 1]).unwrap_err(),
            CoreError::InvalidEnvelope
        );
        let short = seal_block(&key, K, "x", 0, true, b"a").unwrap();
        assert_eq!(
            open_block(&key, K, "x", 0, false, &short).unwrap_err(),
            CoreError::InvalidEnvelope
        );
    }
}
