// File block streams, Send, Reverse Send and attachment metadata.
// Vectors in vectors/send.json and vectors/attachment.json, written by
// `node scripts/vectors/send.mjs` and `node scripts/vectors/attachment.mjs`
// (Node's Argon2id, HKDF and X25519, XChaCha20-Poly1305 from
// @noble/ciphers: independent of this crate).
use serde_json::Value;
use sha2::{Digest, Sha256};
use wirevault_core::CoreError;
use wirevault_core::crypto::attachment::{
    AttachmentMeta, open_attachment_meta, reseal_attachment_meta, seal_attachment_meta,
};
use wirevault_core::crypto::block::{
    BLOCK_SIZE, BlockKind, BlockReader, BlockWriter, SEALED_BLOCK_SIZE, open_blocks, seal_blocks,
};
use wirevault_core::crypto::send::{
    open_send_meta, open_send_owner_meta, open_send_request_key, seal_send_meta,
    seal_send_request_key, send_key, send_proof, unwrap_submission_key, wrap_submission_key,
};
use wirevault_core::crypto::{
    KdfParams, aad, derive_key, generate_key_pair, public_key_of, random_key, testing,
};

fn vectors(name: &str) -> Value {
    let text = match name {
        "send" => include_str!("vectors/send.json"),
        _ => include_str!("vectors/attachment.json"),
    };
    serde_json::from_str(text).unwrap()
}

fn h(v: &Value, k: &str) -> Vec<u8> {
    hex::decode(v[k].as_str().unwrap()).unwrap()
}

fn h32(v: &Value, k: &str) -> [u8; 32] {
    h(v, k).try_into().unwrap()
}

fn h24(v: &Value, k: &str) -> [u8; 24] {
    h(v, k).try_into().unwrap()
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap()
}

fn kind(v: &Value) -> BlockKind {
    match s(v, "kind") {
        "send" => BlockKind::Send,
        "attachment" => BlockKind::Attachment,
        other => panic!("unknown kind {other}"),
    }
}

/// Seals a stream block by block with the given nonces, as the script does.
fn seal_stream_with(
    key: &[u8; 32],
    kind: BlockKind,
    id: &str,
    plain: &[u8],
    nonce: impl Fn(usize) -> [u8; 24],
) -> Vec<u8> {
    let count = plain.len().div_ceil(BLOCK_SIZE).max(1);
    let mut out = Vec::new();
    for i in 0..count {
        let end = plain.len().min((i + 1) * BLOCK_SIZE);
        out.extend(testing::seal_block_with_nonce(
            key,
            kind,
            id,
            i as u32,
            i + 1 == count,
            &nonce(i),
            &plain[i * BLOCK_SIZE..end],
        ));
    }
    out
}

/// Checks a small stream vector: sealed byte-exact, and opened back.
fn check_stream(c: &Value) {
    let key = h32(c, "key_hex");
    let nonce = h24(c, "nonce_hex");
    let plain = h(c, "plaintext_hex");
    let stream = h(c, "stream_hex");
    assert_eq!(
        seal_stream_with(&key, kind(c), s(c, "id"), &plain, |_| nonce),
        stream
    );
    assert_eq!(
        *open_blocks(&key, kind(c), s(c, "id"), &stream).unwrap(),
        plain
    );
}

#[test]
fn vectors_file_blocks() {
    let v = vectors("send");
    for c in v["block_aad"].as_array().unwrap() {
        assert_eq!(
            hex::encode(aad::file_block(
                kind(c),
                s(c, "id"),
                c["index"].as_u64().unwrap() as u32,
                c["last"].as_bool().unwrap()
            )),
            s(c, "aad_hex")
        );
    }
    for c in v["streams"].as_array().unwrap() {
        check_stream(c);
    }
    for c in v["big_streams"].as_array().unwrap() {
        let key = h32(c, "key_hex");
        let len = c["plaintext_len"].as_u64().unwrap() as usize;
        let start = c["nonce_start"].as_u64().unwrap() as usize;
        let plain: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
        let stream = seal_stream_with(&key, kind(c), s(c, "id"), &plain, |i| {
            std::array::from_fn(|j| ((start + i + j) & 0xff) as u8)
        });
        assert_eq!(stream.len() as u64, c["stream_len"].as_u64().unwrap());
        assert_eq!(
            hex::encode(Sha256::digest(&stream)),
            s(c, "stream_sha256_hex")
        );
        assert_eq!(
            *open_blocks(&key, kind(c), s(c, "id"), &stream).unwrap(),
            plain
        );
        // Block by block through the reader, which finds the last block
        // itself; cut before the last block, finish refuses.
        let blocks: Vec<&[u8]> = stream.chunks(SEALED_BLOCK_SIZE).collect();
        let mut reader = BlockReader::new(&key, kind(c), s(c, "id"));
        let mut opened = Vec::new();
        for (i, b) in blocks.iter().enumerate() {
            opened.extend_from_slice(&reader.push(b).unwrap());
            if i + 1 < blocks.len() {
                assert_eq!(reader.finish().unwrap_err(), CoreError::Decrypt);
            }
        }
        reader.finish().unwrap();
        // The same stream from the writer opens the same way.
        let mut writer = BlockWriter::new(&key, kind(c), s(c, "id"));
        let chunks: Vec<&[u8]> = plain.chunks(BLOCK_SIZE).collect();
        let mut rewritten = Vec::new();
        for (i, p) in chunks.iter().enumerate() {
            rewritten.extend(writer.push(p, i + 1 == chunks.len()).unwrap());
        }
        writer.finish().unwrap();
        assert_eq!(
            *open_blocks(&key, kind(c), s(c, "id"), &rewritten).unwrap(),
            plain
        );
        assert_eq!(opened, plain);
    }
}

#[test]
fn vectors_send() {
    let v = vectors("send");
    let sends = v["sends"].as_array().unwrap();
    // The NFD-typed password gives the NFC case's password key.
    assert_ne!(sends[1]["password"], sends[2]["password"]);
    assert_eq!(sends[1]["password_key_hex"], sends[2]["password_key_hex"]);
    for c in sends {
        let link = h32(c, "link_key_hex");
        let password_key = c["password"].as_str().map(|pw| {
            let p: KdfParams = serde_json::from_value(c["params"].clone()).unwrap();
            let k = derive_key(pw, &h(c, "salt_hex"), p).unwrap();
            assert_eq!(hex::encode(*k), s(c, "password_key_hex"));
            assert_eq!(hex::encode(send_proof(&link, &k)), s(c, "proof_hex"));
            k
        });
        let key = send_key(&link, password_key.as_deref());
        assert_eq!(hex::encode(*key), s(c, "content_key_hex"));
        assert_eq!(h(&c["text"], "key_hex"), key.to_vec());
        check_stream(&c["text"]);
        let id = s(c, "id");
        assert_eq!(hex::encode(aad::send_meta(id)), s(c, "meta_aad_hex"));
        let meta = s(c, "meta_plaintext").as_bytes();
        assert_eq!(
            testing::seal_with_nonce(&key, &h24(c, "meta_nonce_hex"), meta, &aad::send_meta(id)),
            s(c, "meta_envelope")
        );
        assert_eq!(
            &*open_send_meta(&key, s(c, "meta_envelope"), id).unwrap(),
            meta
        );
    }
}

#[test]
fn vectors_send_request() {
    for c in vectors("send")["requests"].as_array().unwrap() {
        let id = s(c, "id");
        let data_key = h32(c, "data_key_hex");
        let private = h32(c, "request_private_hex");
        assert_eq!(
            hex::encode(public_key_of(&private)),
            s(c, "request_public_hex")
        );
        assert_eq!(hex::encode(aad::send_request(id)), s(c, "aad_hex"));
        assert_eq!(
            testing::seal_with_nonce(
                &data_key,
                &h24(c, "nonce_hex"),
                &private,
                &aad::send_request(id)
            ),
            s(c, "sealed_private_key")
        );
        assert_eq!(
            *open_send_request_key(&data_key, s(c, "sealed_private_key"), id).unwrap(),
            private
        );
        let sub = &c["submission"];
        let content_key = h32(sub, "key_hex");
        assert_eq!(
            testing::wrap_with(
                &content_key,
                &h32(c, "request_public_hex"),
                &h32(sub, "ephemeral_private_hex"),
                &h24(sub, "nonce_hex"),
                &aad::send_request(id),
            ),
            s(sub, "envelope")
        );
        assert_eq!(
            *unwrap_submission_key(s(sub, "envelope"), &private, id).unwrap(),
            content_key
        );
        let meta = s(c, "submission_meta_plaintext").as_bytes();
        assert_eq!(
            testing::seal_with_nonce(
                &content_key,
                &h24(c, "submission_meta_nonce_hex"),
                meta,
                &aad::send_meta(id)
            ),
            s(c, "submission_meta_envelope")
        );
        assert_eq!(
            &*open_send_meta(&content_key, s(c, "submission_meta_envelope"), id).unwrap(),
            meta
        );
        check_stream(&c["submission_text"]);
    }
}

#[test]
fn vectors_send_owner_meta() {
    for c in vectors("send")["owner_metas"].as_array().unwrap() {
        let (id, key) = (s(c, "id"), h32(c, "data_key_hex"));
        assert_eq!(hex::encode(aad::send_owner_meta(id)), s(c, "aad_hex"));
        let plain = s(c, "plaintext").as_bytes();
        assert_eq!(
            testing::seal_with_nonce(&key, &h24(c, "nonce_hex"), plain, &aad::send_owner_meta(id)),
            s(c, "envelope")
        );
        assert_eq!(
            &*open_send_owner_meta(&key, s(c, "envelope"), id).unwrap(),
            plain
        );
        // Bound to its id and its domain: not another Send's, not a Send's meta.
        assert!(open_send_owner_meta(&key, s(c, "envelope"), "other").is_err());
        assert!(open_send_meta(&key, s(c, "envelope"), id).is_err());
        assert!(open_send_owner_meta(&random_key().unwrap(), s(c, "envelope"), id).is_err());
    }
}

#[test]
fn vectors_attachment() {
    for c in vectors("attachment")["attachments"].as_array().unwrap() {
        let (item_id, att_id) = (s(c, "item_id"), s(c, "attachment_id"));
        let item_key = h32(c, "item_key_hex");
        let new_key = h32(c, "new_item_key_hex");
        assert_eq!(
            hex::encode(aad::attachment(item_id, att_id)),
            s(c, "aad_hex")
        );
        let meta = AttachmentMeta {
            file_key: zeroize::Zeroizing::new(h32(c, "file_key_hex")),
            name: s(c, "name").into(),
            size: c["size"].as_u64().unwrap(),
            mime: s(c, "mime").into(),
        };
        assert_eq!(
            testing::seal_attachment_meta_with(
                &item_key,
                item_id,
                att_id,
                &meta,
                &h24(c, "nonce_hex")
            ),
            s(c, "envelope")
        );
        let opened = open_attachment_meta(&item_key, s(c, "envelope"), item_id, att_id).unwrap();
        assert_eq!(*opened.file_key, *meta.file_key);
        assert_eq!(
            (opened.name.as_str(), opened.size, opened.mime.as_str()),
            (s(c, "name"), meta.size, s(c, "mime"))
        );
        // The script's reseal opens like ours.
        let theirs =
            open_attachment_meta(&new_key, s(c, "resealed_envelope"), item_id, att_id).unwrap();
        assert_eq!(*theirs.file_key, *meta.file_key);
        let ours =
            reseal_attachment_meta(&item_key, &new_key, s(c, "envelope"), item_id, att_id).unwrap();
        assert_eq!(
            *open_attachment_meta(&new_key, &ours, item_id, att_id)
                .unwrap()
                .file_key,
            *meta.file_key
        );
        assert_eq!(
            testing::seal_with_nonce(
                &new_key,
                &h24(c, "reseal_nonce_hex"),
                s(c, "meta_plaintext").as_bytes(),
                &aad::attachment(item_id, att_id)
            ),
            s(c, "resealed_envelope")
        );
        assert_eq!(
            testing::seal_with_nonce(
                &item_key,
                &h24(c, "reseal_nonce_hex"),
                s(c, "huge_size_plaintext").as_bytes(),
                &aad::attachment(item_id, att_id)
            ),
            s(c, "huge_size_envelope")
        );
        let huge =
            open_attachment_meta(&item_key, s(c, "huge_size_envelope"), item_id, att_id).unwrap();
        assert_eq!(huge.size, 1 << 60);
        check_stream(&c["file"]);
        // The file opens with the key from the metadata.
        assert_eq!(h(&c["file"], "key_hex"), opened.file_key.to_vec());
    }
}

#[test]
fn a_send_needs_the_link_key_and_the_password() {
    let (link, pw) = (random_key().unwrap(), random_key().unwrap());
    let key = send_key(&link, Some(&pw));
    let stream = seal_blocks(&key, BlockKind::Send, "s1", b"secret").unwrap();
    for wrong in [send_key(&link, None), send_key(&pw, Some(&link))] {
        assert_eq!(
            open_blocks(&wrong, BlockKind::Send, "s1", &stream).unwrap_err(),
            CoreError::Decrypt
        );
    }
    assert_eq!(
        &*open_blocks(&key, BlockKind::Send, "s1", &stream).unwrap(),
        b"secret"
    );
    let meta = seal_send_meta(&key, "s1", b"{}").unwrap();
    assert_eq!(
        open_send_meta(&link, &meta, "s1").unwrap_err(),
        CoreError::Decrypt
    );
    // The proof is stable for the same keys and changes with the link key.
    let salt = [3u8; 16];
    let a = derive_key("pw", &salt, KdfParams::MIN).unwrap();
    let b = derive_key("pw", &salt, KdfParams::MIN).unwrap();
    assert_eq!(send_proof(&link, &a), send_proof(&link, &b));
    assert_ne!(send_proof(&link, &a), send_proof(&pw, &a));
}

#[test]
fn a_submission_opens_with_the_request_key_only() {
    let request = generate_key_pair().unwrap();
    let vault_key = random_key().unwrap();
    let sealed = seal_send_request_key(&vault_key, &request.private, "r1").unwrap();
    let private = open_send_request_key(&vault_key, &sealed, "r1").unwrap();

    let content = random_key().unwrap();
    let wrapped = wrap_submission_key(&content, &request.public, "r1").unwrap();
    assert!(wrapped.starts_with("wv1.x25519-xc20p."));
    let stream = seal_blocks(&content, BlockKind::Send, "r1", b"file").unwrap();
    let opened = unwrap_submission_key(&wrapped, &private, "r1").unwrap();
    assert_eq!(
        &*open_blocks(&opened, BlockKind::Send, "r1", &stream).unwrap(),
        b"file"
    );

    let other = generate_key_pair().unwrap();
    assert_eq!(
        unwrap_submission_key(&wrapped, &other.private, "r1").unwrap_err(),
        CoreError::Decrypt
    );
    assert_eq!(
        unwrap_submission_key(&wrapped, &private, "r2").unwrap_err(),
        CoreError::Decrypt
    );
    assert_eq!(
        open_send_request_key(&random_key().unwrap(), &sealed, "r1").unwrap_err(),
        CoreError::Decrypt
    );
}

#[test]
fn an_attachment_survives_an_item_key_rotation_without_touching_the_file() {
    let (old, new) = (random_key().unwrap(), random_key().unwrap());
    let file_key = random_key().unwrap();
    let file = seal_blocks(&file_key, BlockKind::Attachment, "a1", b"data").unwrap();
    let meta = AttachmentMeta {
        file_key,
        name: "x.txt".into(),
        size: 4,
        mime: "text/plain".into(),
    };
    let e = seal_attachment_meta(&old, "i1", "a1", &meta).unwrap();
    let moved = reseal_attachment_meta(&old, &new, &e, "i1", "a1").unwrap();
    let got = open_attachment_meta(&new, &moved, "i1", "a1").unwrap();
    assert_eq!(
        &*open_blocks(&got.file_key, BlockKind::Attachment, "a1", &file).unwrap(),
        b"data"
    );
    // A file block is no Send block.
    assert_eq!(
        open_blocks(&got.file_key, BlockKind::Send, "a1", &file).unwrap_err(),
        CoreError::Decrypt
    );
    assert_eq!(
        reseal_attachment_meta(&new, &old, &e, "i1", "a1").unwrap_err(),
        CoreError::Decrypt
    );
}
