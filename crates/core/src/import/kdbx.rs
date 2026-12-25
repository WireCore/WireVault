//! KeePass KDBX 4 (4.0 and 4.1): outer AES-256-CBC or ChaCha20, KDF Argon2d/Argon2id or
//! AES-KDF, HMAC-SHA256 block stream, optional gzip, inner ChaCha20 for protected
//! values. Groups below the root group become folders; the recycle bin is trashed.
//! A wrong password or key file shows only in the header HMAC (`DECRYPT_FAILED`);
//! every other mismatch is a broken file (`IMPORT_FORMAT`).

use aes::Aes256;
use aes::cipher::{BlockCipherEncrypt, KeyInit};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use cbc::cipher::{BlockModeDecrypt, KeyIvInit, block_padding::Pkcs7};
use chacha20::ChaCha20;
use chacha20::cipher::StreamCipher;
use hmac::{Hmac, Mac};
use quick_xml::Reader;
use quick_xml::events::{BytesRef, BytesStart, Event};
use serde_json::json;
use sha2::{Digest, Sha256, Sha512};
use std::collections::HashSet;
use std::io::Read;
use zeroize::Zeroizing;

use super::{
    Files, Ids, ImportResult, ImportWarning, MAX_ARCHIVE_BYTES, MAX_FOLDER_DEPTH, MAX_ITEMS,
    MAX_UNPACKED_BYTES, add_field, blank, clamp_folder, custom_field, finish, login, plain,
    push_folder, set, unix_timestamp,
};
use crate::CoreError;
use crate::item::Item;
use crate::ssh::unhex;

const SIG: [u8; 8] = [0x03, 0xd9, 0xa2, 0x9a, 0x67, 0xfb, 0x4b, 0xb5];
const AES256: [u8; 16] = uuid(0x31c1f2e6_bf71_4350_be58_05216afc5aff);
const CHACHA20: [u8; 16] = uuid(0xd6038a2b_8b6f_4cb5_a524_339a31dbb59a);
const ARGON2D: [u8; 16] = uuid(0xef636ddf_8c29_444b_91f7_a9a403e30a0c);
const ARGON2ID: [u8; 16] = uuid(0x9e298b19_56db_4773_b23d_fc3ec6f0a1e6);
const AES_KDF: [u8; 16] = uuid(0xc9d9f39a_628a_4460_bf74_0d08c18a4fea);
const AES_KDF_3: [u8; 16] = uuid(0x7c02bb82_79a7_4ac0_927d_114a00648238);

/// KDF bounds (`KDF_PARAMS` beyond them): memory could crash the worker, the
/// others would keep it busy for many minutes. The defaults are far below:
/// KeePassXC Argon2 64 MiB x a few iterations, KeePass 2 AES-KDF tuned to about 1 s.
const MAX_ARGON_MEMORY: u64 = 1 << 30;
const MAX_ARGON_ITERATIONS: u64 = 1000;
const MAX_ARGON_PARALLELISM: u64 = 64;
/// Memory (KiB) x iterations: 16 GiB of passes, e.g. 1 GiB x 16 or 64 MiB x 256;
/// about 4 to 10 minutes in a single-threaded WASM worker at the worst.
const MAX_ARGON_WORK: u64 = 16 << 20;
/// 2 x 100 M AES block encryptions in software AES: roughly 1 to 2 minutes in WASM.
const MAX_AES_ROUNDS: u64 = 100_000_000;
/// Strings and binaries kept per entry: beyond `MAX_FIELDS` (500) the item is invalid anyway.
const MAX_ENTRY_PARTS: usize = 600;
/// Seconds from 0001-01-01 (KDBX times) to 1970-01-01.
const UNIX_EPOCH: i64 = 62_135_596_800;

const fn uuid(v: u128) -> [u8; 16] {
    v.to_be_bytes()
}

fn bad() -> CoreError {
    CoreError::ImportFormat(None)
}

/// Any KeePass database (KDB 1.x, KDBX 2 to 4).
pub(crate) fn is_keepass(file: &[u8]) -> bool {
    file.starts_with(&SIG[..4])
}

/// Only KDBX 4.x is read; older versions are `IMPORT_UNSUPPORTED`.
pub(crate) fn check_version(file: &[u8]) -> Result<(), CoreError> {
    let head = file.get(..12).ok_or_else(bad)?;
    if head[4..8] != SIG[4..] || u16::from_le_bytes([head[10], head[11]]) != 4 {
        return Err(CoreError::ImportUnsupported);
    }
    Ok(())
}

fn take<'a>(b: &'a [u8], pos: &mut usize, n: usize) -> Result<&'a [u8], CoreError> {
    let s = b
        .get(*pos..pos.checked_add(n).ok_or_else(bad)?)
        .ok_or_else(bad)?;
    *pos += n;
    Ok(s)
}

fn take_len(b: &[u8], pos: &mut usize) -> Result<usize, CoreError> {
    let n = take(b, pos, 4)?;
    Ok(u32::from_le_bytes(n.try_into().expect("4 bytes")) as usize)
}

/// `(id, data)` of a header field.
type Fields<'a> = Vec<(u8, &'a [u8])>;

/// The fields up to the end field (id 0), and where they end. Header fields have a
/// u32 length, inner header fields too.
fn fields(b: &[u8], mut pos: usize) -> Result<(Fields<'_>, usize), CoreError> {
    let mut out = vec![];
    loop {
        let id = take(b, &mut pos, 1)?[0];
        let n = take_len(b, &mut pos)?;
        let data = take(b, &mut pos, n)?;
        if id == 0 {
            return Ok((out, pos));
        }
        if out.len() >= MAX_ITEMS {
            return Err(CoreError::ImportTooLarge);
        }
        out.push((id, data));
    }
}

fn field<'a>(f: &[(u8, &'a [u8])], id: u8) -> Result<&'a [u8], CoreError> {
    f.iter().find(|x| x.0 == id).map(|x| x.1).ok_or_else(bad)
}

pub(crate) fn import(
    file: &[u8],
    password: Option<&str>,
    key_file: Option<&[u8]>,
    max_attachment: u64,
) -> Result<ImportResult, CoreError> {
    if file.len() > MAX_ARCHIVE_BYTES {
        return Err(CoreError::ImportTooLarge);
    }
    check_version(file)?;
    let (header, end) = fields(file, 12)?;
    let check = file.get(end..end + 64).ok_or_else(bad)?;
    if Sha256::digest(&file[..end])[..] != check[..32] {
        return Err(bad());
    }
    let (cipher, seed, iv) = (field(&header, 2)?, field(&header, 4)?, field(&header, 7)?);
    if cipher != AES256 && cipher != CHACHA20 {
        return Err(CoreError::ImportUnsupported);
    }
    let gzip = match field(&header, 3)? {
        [0, 0, 0, 0] => false,
        [1, 0, 0, 0] => true,
        _ => return Err(CoreError::ImportUnsupported),
    };
    if seed.len() != 32 {
        return Err(bad());
    }
    let composite = composite(password, key_file)?;
    let transformed = transform(field(&header, 11)?, &composite)?;
    let hmac_key = Zeroizing::new(<[u8; 64]>::from(
        Sha512::new()
            .chain_update(seed)
            .chain_update(&transformed[..])
            .chain_update([1])
            .finalize(),
    ));
    block_mac(&hmac_key, u64::MAX)
        .chain_update(&file[..end])
        .verify_slice(&check[32..])
        .map_err(|_| CoreError::Decrypt)?;
    let key = Zeroizing::new(<[u8; 32]>::from(
        Sha256::new()
            .chain_update(seed)
            .chain_update(&transformed[..])
            .finalize(),
    ));
    let mut payload = Zeroizing::new(blocks(&file[end + 64..], &hmac_key)?);
    if cipher == AES256 {
        let n = cbc::Decryptor::<Aes256>::new_from_slices(&*key, iv)
            .map_err(|_| bad())?
            .decrypt_padded::<Pkcs7>(&mut payload)
            .map_err(|_| bad())?
            .len();
        payload.truncate(n);
    } else {
        ChaCha20::new_from_slices(&*key, iv)
            .map_err(|_| bad())?
            .apply_keystream(&mut payload);
    }
    if gzip {
        payload = gunzip(&payload)?;
    }
    let (inner, start) = fields(&payload, 0)?;
    if field(&inner, 1)? != 3u32.to_le_bytes() {
        return Err(CoreError::ImportUnsupported); // Salsa20 belongs to KDBX 3
    }
    let stream_key = Sha512::digest(field(&inner, 2)?);
    let stream = ChaCha20::new_from_slices(&stream_key[..32], &stream_key[32..44])
        .expect("key and nonce length");
    // A binary starts with a flags byte (protected in memory).
    let binaries: Vec<&[u8]> = inner
        .iter()
        .filter(|x| x.0 == 3)
        .map(|x| x.1.get(1..).ok_or_else(bad))
        .collect::<Result<_, _>>()?;
    let xml = std::str::from_utf8(&payload[start..]).map_err(|_| bad())?;
    parse(xml, stream, &binaries, max_attachment)
}

/// HMAC-SHA256 of block `index` (`u64::MAX`: the header).
fn block_mac(hmac_key: &[u8; 64], index: u64) -> Hmac<Sha256> {
    let key = Sha512::new()
        .chain_update(index.to_le_bytes())
        .chain_update(hmac_key)
        .finalize();
    Hmac::<Sha256>::new_from_slice(&key).expect("any key length")
}

/// The blocks' data joined, each block checked; a block of length 0 ends the stream.
fn blocks(mut b: &[u8], hmac_key: &[u8; 64]) -> Result<Vec<u8>, CoreError> {
    let mut out = Vec::new();
    let mut index = 0u64;
    loop {
        let mut pos = 0;
        let mac = take(b, &mut pos, 32)?;
        let len = take(b, &mut pos, 4)?;
        let n = i32::from_le_bytes(len.try_into().expect("4 bytes"));
        let data = take(b, &mut pos, usize::try_from(n).map_err(|_| bad())?)?;
        block_mac(hmac_key, index)
            .chain_update(index.to_le_bytes())
            .chain_update(len)
            .chain_update(data)
            .verify_slice(mac)
            .map_err(|_| bad())?;
        if n == 0 {
            return Ok(out);
        }
        out.extend_from_slice(data);
        b = &b[pos..];
        index += 1;
    }
}

/// The unpacked payload (plaintext). It grows by hand, so that every buffer it leaves
/// behind is zeroed: a plain `Vec` growth frees its old copy with the plaintext in it.
fn gunzip(data: &[u8]) -> Result<Zeroizing<Vec<u8>>, CoreError> {
    let mut dec = flate2::read::GzDecoder::new(data).take(MAX_UNPACKED_BYTES as u64 + 1);
    let mut out = Zeroizing::new(Vec::new());
    let mut chunk = Zeroizing::new([0u8; 16 * 1024]);
    loop {
        let n = dec.read(&mut chunk[..]).map_err(|_| bad())?;
        if n == 0 {
            break;
        }
        if out.capacity() - out.len() < n {
            let mut bigger = Zeroizing::new(Vec::with_capacity(
                (out.capacity() * 2).max(out.len() + n).max(64 * 1024),
            ));
            bigger.extend_from_slice(&out);
            // The old buffer is zeroed when it drops here.
            out = bigger;
        }
        out.extend_from_slice(&chunk[..n]);
    }
    if out.len() > MAX_UNPACKED_BYTES {
        return Err(CoreError::ImportTooLarge);
    }
    Ok(out)
}

/// SHA-256 over SHA-256(password) and the key file's key. An empty password counts as
/// none (KeePassXC); without both nothing can open the file.
fn composite(
    password: Option<&str>,
    key_file: Option<&[u8]>,
) -> Result<Zeroizing<[u8; 32]>, CoreError> {
    let password = password.filter(|p| !p.is_empty());
    if password.is_none() && key_file.is_none() {
        return Err(CoreError::Decrypt);
    }
    let mut h = Sha256::new();
    if let Some(p) = password {
        h.update(Sha256::digest(p.as_bytes()));
    }
    if let Some(k) = key_file {
        h.update(&key_file_key(k)?[..]);
    }
    Ok(Zeroizing::new(h.finalize().into()))
}

/// The key of a key file as KeePass reads it: XML (v1 base64, v2 hex with a check),
/// 32 raw bytes, 64 hex digits, otherwise the SHA-256 of the whole file.
fn key_file_key(file: &[u8]) -> Result<Zeroizing<[u8; 32]>, CoreError> {
    if let Some(k) = xml_key(file)? {
        return Ok(k);
    }
    let mut k = Zeroizing::new([0u8; 32]);
    let hex = std::str::from_utf8(file).ok().filter(|_| file.len() == 64);
    match hex.and_then(unhex) {
        Some(b) => k.copy_from_slice(&b),
        None if file.len() == 32 => k.copy_from_slice(file),
        None => k.copy_from_slice(&Sha256::digest(file)),
    }
    Ok(k)
}

/// `None` when the file is no `<KeyFile>` document. A broken XML key file is the
/// wrong key (`DECRYPT_FAILED`), as in KeePass.
fn xml_key(file: &[u8]) -> Result<Option<Zeroizing<[u8; 32]>>, CoreError> {
    let file = file.strip_prefix(b"\xef\xbb\xbf").unwrap_or(file);
    let Ok(text) = std::str::from_utf8(file) else {
        return Ok(None);
    };
    let mut r = Reader::from_str(text);
    let (mut root, mut cur) = (false, String::new());
    let (mut version, mut data, mut hash) = (String::new(), Zeroizing::new(String::new()), None);
    loop {
        match r.read_event() {
            Ok(Event::Start(e)) => {
                let name = e.local_name().as_ref().to_string();
                if !root && name != "KeyFile" {
                    return Ok(None);
                }
                root = true;
                if name == "Data" {
                    hash = attr(&e, "Hash");
                }
                cur = name;
            }
            Ok(Event::Text(t)) if cur == "Version" => version.push_str(&t.xml10_content()),
            Ok(Event::Text(t)) if cur == "Data" => data.push_str(&t.xml10_content()),
            Ok(Event::End(_)) => cur.clear(),
            Ok(Event::Eof) => break,
            Err(_) => return Ok(None),
            _ => {}
        }
    }
    if !root {
        return Ok(None);
    }
    let wrong = || CoreError::Decrypt;
    let key = Zeroizing::new(match version.trim().split('.').next() {
        Some("1") => B64.decode(data.trim()).map_err(|_| wrong())?,
        Some("2") => {
            let hex: String = data.split_whitespace().collect();
            let k = unhex(&hex).ok_or_else(wrong)?;
            let sum = Sha256::digest(&k);
            if hash.as_deref().and_then(unhex).as_deref() != Some(&sum[..4]) {
                return Err(wrong());
            }
            k
        }
        _ => return Err(CoreError::ImportUnsupported),
    });
    let k: [u8; 32] = key.as_slice().try_into().map_err(|_| wrong())?;
    Ok(Some(Zeroizing::new(k)))
}

/// The KDF's VariantDictionary as (key, value) pairs; numbers are read by their length.
fn variant_dict(b: &[u8]) -> Result<Vec<(&str, &[u8])>, CoreError> {
    let mut pos = 0;
    if take(b, &mut pos, 2)?[1] != 1 {
        return Err(CoreError::ImportUnsupported);
    }
    let mut out = vec![];
    loop {
        if take(b, &mut pos, 1)?[0] == 0 {
            return Ok(out);
        }
        let n = take_len(b, &mut pos)?;
        let key = std::str::from_utf8(take(b, &mut pos, n)?).map_err(|_| bad())?;
        let n = take_len(b, &mut pos)?;
        out.push((key, take(b, &mut pos, n)?));
    }
}

/// Lanes split the memory, so the work is memory x iterations.
fn argon_bounds(m: u64, t: u64, p: u64) -> Result<(), CoreError> {
    if m > MAX_ARGON_MEMORY
        || t > MAX_ARGON_ITERATIONS
        || p > MAX_ARGON_PARALLELISM
        || (m / 1024) * t > MAX_ARGON_WORK
    {
        return Err(CoreError::KdfParams);
    }
    Ok(())
}

/// The transformed key; parameters are checked before anything is derived.
fn transform(params: &[u8], composite: &[u8; 32]) -> Result<Zeroizing<[u8; 32]>, CoreError> {
    let d = variant_dict(params)?;
    let get = |k: &str| d.iter().find(|x| x.0 == k).map(|x| x.1);
    let num = |k: &str| match get(k) {
        Some(v) if v.len() == 4 => Ok(u64::from(u32::from_le_bytes(v.try_into().expect("4")))),
        Some(v) if v.len() == 8 => Ok(u64::from_le_bytes(v.try_into().expect("8"))),
        _ => Err(bad()),
    };
    let uuid = get("$UUID").ok_or_else(bad)?;
    let salt = get("S").ok_or_else(bad)?;
    let mut out = Zeroizing::new([0u8; 32]);
    if uuid == ARGON2D || uuid == ARGON2ID {
        let (m, t, p) = (num("M")?, num("I")?, num("P")?);
        argon_bounds(m, t, p)?;
        let version = match num("V")? {
            0x10 => Version::V0x10,
            0x13 => Version::V0x13,
            _ => return Err(CoreError::ImportUnsupported),
        };
        // A secret key or associated data: never written by KeePass or KeePassXC.
        if get("K").is_some() || get("A").is_some() {
            return Err(CoreError::ImportUnsupported);
        }
        let params = Params::new((m / 1024) as u32, t as u32, p as u32, Some(32))
            .map_err(|_| CoreError::KdfParams)?;
        let alg = if uuid == ARGON2D {
            Algorithm::Argon2d
        } else {
            Algorithm::Argon2id
        };
        Argon2::new(alg, version, params)
            .hash_password_into(composite, salt, &mut *out)
            .map_err(|_| CoreError::KdfParams)?;
    } else if uuid == AES_KDF || uuid == AES_KDF_3 {
        let rounds = num("R")?;
        if rounds > MAX_AES_ROUNDS {
            return Err(CoreError::KdfParams);
        }
        let aes = Aes256::new_from_slice(salt).map_err(|_| bad())?;
        let mut halves = [
            aes::Block::try_from(&composite[..16]).expect("16 bytes"),
            aes::Block::try_from(&composite[16..]).expect("16 bytes"),
        ];
        for _ in 0..rounds {
            aes.encrypt_blocks(&mut halves);
        }
        let digest = Sha256::new()
            .chain_update(halves[0])
            .chain_update(halves[1])
            .finalize();
        out.copy_from_slice(&digest);
        halves.iter_mut().for_each(|h| h.fill(0));
    } else {
        return Err(CoreError::ImportUnsupported);
    }
    Ok(out)
}

fn attr(e: &BytesStart, name: &str) -> Option<String> {
    let a = e.try_get_attribute(name).ok()??;
    Some(a.value.to_string())
}

fn entity(r: &BytesRef) -> Result<char, CoreError> {
    if let Some(c) = r.resolve_char_ref().map_err(|_| bad())? {
        return Ok(c);
    }
    match &**r {
        "amp" => Ok('&'),
        "lt" => Ok('<'),
        "gt" => Ok('>'),
        "quot" => Ok('"'),
        "apos" => Ok('\''),
        _ => Err(bad()),
    }
}

/// A protected value: base64, XORed with the inner stream in document order.
fn unprotect(stream: &mut ChaCha20, b64: &str) -> Result<String, CoreError> {
    let mut b = B64.decode(b64.trim()).map_err(|_| bad())?;
    stream.apply_keystream(&mut b);
    String::from_utf8(b).map_err(|_| bad())
}

#[derive(Default)]
struct Entry {
    /// (key, value, protected)
    strings: Vec<(String, String, bool)>,
    /// (name, index into the inner header's binaries)
    binaries: Vec<(String, Option<usize>)>,
    tags: String,
    created: Option<String>,
}

const STANDARD: [&str; 6] = ["Title", "UserName", "Password", "URL", "Notes", "otp"];

fn entry_item(e: &Entry, idx: usize, ids: &mut Ids, w: &mut Vec<ImportWarning>) -> Item {
    let get = |k: &str| {
        e.strings
            .iter()
            .find(|s| s.0 == k)
            .map_or("", |s| s.1.as_str())
    };
    let (title, notes) = (get("Title"), get("Notes"));
    let (user, pass, url, otp) = (get("UserName"), get("Password"), get("URL"), get("otp"));
    let mut item = if [user, pass, url, otp].iter().all(|v| v.is_empty()) {
        let mut i = blank("note", title);
        set(&mut i, "notes", notes);
        i
    } else {
        login(ids, title, user, pass, &[url], otp, notes)
    };
    let mut passkey = false;
    for (k, v, protected) in &e.strings {
        if STANDARD.contains(&k.as_str()) {
            continue;
        }
        // KeePassXC passkeys are not imported.
        if k.starts_with("KPEX_PASSKEY_") {
            passkey = true;
            continue;
        }
        let ty = match (protected, v.contains('\n')) {
            (true, _) => "concealed",
            (false, true) => "multiline",
            (false, false) => "text",
        };
        add_field(&mut item, custom_field(ids, ty, k, json!(v)));
    }
    if passkey {
        w.push(ImportWarning {
            row_or_index: idx,
            code: "PASSKEY_NOT_IMPORTED".into(),
            detail: title.into(),
        });
    }
    item
}

/// The XML document. Nothing is kept from history entries, but their protected values
/// still advance the inner stream.
fn parse(
    xml: &str,
    mut stream: ChaCha20,
    binaries: &[&[u8]],
    max_attachment: u64,
) -> Result<ImportResult, CoreError> {
    let mut r = Reader::from_str(xml);
    let mut out = ImportResult {
        folders: vec![],
        items: vec![],
        warnings: vec![],
    };
    let (mut ids, mut seen, mut files) = (
        Ids::new()?,
        HashSet::new(),
        Files::new(max_attachment, xml.len()),
    );
    let mut path: Vec<String> = vec![];
    let (mut text, mut protected) = (String::new(), false);
    // (name, in the recycle bin); the first one is the root group.
    let mut groups: Vec<(String, bool)> = vec![];
    let (mut group_count, mut entry_count) = (0, 0);
    let mut recycle_bin = String::new();
    let mut entry: Option<Entry> = None;
    let mut history = false;
    let (mut key, mut value, mut value_protected) = (String::new(), String::new(), false);
    let mut binary_ref = None;
    let mut root = false;
    loop {
        let ev = r.read_event().map_err(|_| bad())?;
        let (start, empty) = match &ev {
            Event::Start(e) => (Some(e), false),
            Event::Empty(e) => (Some(e), true),
            Event::End(_) => (None, true),
            Event::Text(t) => {
                text.push_str(&t.xml10_content());
                continue;
            }
            Event::CData(c) => {
                text.push_str(c);
                continue;
            }
            Event::GeneralRef(g) => {
                text.push(entity(g)?);
                continue;
            }
            Event::Eof => break,
            _ => continue,
        };
        if let Some(e) = start {
            let name = e.local_name().as_ref().to_string();
            if path.is_empty() && name != "KeePassFile" {
                return Err(bad());
            }
            if path.len() > 2 * MAX_FOLDER_DEPTH {
                return Err(CoreError::ImportTooLarge);
            }
            text.clear();
            protected = attr(e, "Protected").as_deref() == Some("True");
            match (path.last().map(String::as_str), name.as_str()) {
                (Some("Root"), "Group") | (Some("Group"), "Group") => {
                    group_count += 1;
                    if group_count > MAX_ITEMS {
                        return Err(CoreError::ImportTooLarge);
                    }
                    let trashed = groups.last().is_some_and(|g| g.1);
                    groups.push((String::new(), trashed));
                }
                (Some("Group"), "Entry") => {
                    entry_count += 1;
                    if entry_count > MAX_ITEMS {
                        return Err(CoreError::ImportTooLarge);
                    }
                    entry = Some(Entry::default());
                }
                (Some("Entry"), "History") => history = true,
                (Some("Binary"), "Value") => {
                    binary_ref = attr(e, "Ref").and_then(|r| r.parse().ok());
                }
                (Some("KeePassFile"), "Root") => root = true,
                _ => {}
            }
            path.push(name);
            if !empty {
                continue;
            }
        }
        let name = path.pop().ok_or_else(bad)?;
        let mut v = std::mem::take(&mut text);
        let was_protected = std::mem::take(&mut protected);
        if was_protected {
            v = unprotect(&mut stream, &v)?;
        }
        let in_entry = entry.is_some() && !history;
        match (path.last().map(String::as_str), name.as_str()) {
            (Some("Meta"), "RecycleBinUUID") => recycle_bin = v,
            (Some("Group"), "UUID") if !recycle_bin.is_empty() && v == recycle_bin => {
                groups.last_mut().ok_or_else(bad)?.1 = true;
            }
            (Some("Group"), "Name") => {
                let g = groups.last_mut().ok_or_else(bad)?;
                g.0 = v;
                if groups.len() > 1 && !groups.last().is_some_and(|g| g.1) {
                    let p = folder(&groups);
                    let p = clamp_folder(&p, out.items.len() + 1, &mut out.warnings);
                    push_folder(&mut out.folders, &mut seen, &p);
                }
            }
            (Some("String" | "Binary"), "Key") if in_entry => key = v,
            (Some("String"), "Value") if in_entry => (value, value_protected) = (v, was_protected),
            (Some("Entry"), "String") if in_entry => {
                let e = entry.as_mut().ok_or_else(bad)?;
                if e.strings.len() < MAX_ENTRY_PARTS {
                    let s = (
                        std::mem::take(&mut key),
                        std::mem::take(&mut value),
                        value_protected,
                    );
                    e.strings.push(s);
                }
            }
            (Some("Entry"), "Binary") if in_entry => {
                let e = entry.as_mut().ok_or_else(bad)?;
                if e.binaries.len() < MAX_ENTRY_PARTS {
                    e.binaries
                        .push((std::mem::take(&mut key), binary_ref.take()));
                }
            }
            (Some("Entry"), "Tags") if in_entry => entry.as_mut().ok_or_else(bad)?.tags = v,
            (Some("Times"), "CreationTime")
                if in_entry && path.len() >= 2 && path[path.len() - 2] == "Entry" =>
            {
                // KDBX 4: base64 of an i64 (LE) of seconds since 0001-01-01.
                let secs = B64.decode(v.trim()).ok().and_then(|b| b.try_into().ok());
                entry.as_mut().ok_or_else(bad)?.created = secs
                    .and_then(|b| i64::from_le_bytes(b).checked_sub(UNIX_EPOCH))
                    .and_then(unix_timestamp);
            }
            (Some("Entry"), "History") => history = false,
            (Some("Group"), "Entry") => {
                let e = entry.take().ok_or_else(bad)?;
                let idx = entry_count;
                let item = entry_item(&e, idx, &mut ids, &mut out.warnings);
                let Some(item) = finish(item, idx, &mut out.warnings)? else {
                    continue;
                };
                let trashed = groups.last().is_some_and(|g| g.1);
                let f = if trashed {
                    String::new()
                } else {
                    folder(&groups)
                };
                let f = clamp_folder(&f, idx, &mut out.warnings);
                let mut imported = plain(item, &f, false, e.created);
                imported.trashed = trashed;
                imported.tags = e
                    .tags
                    .split([';', ','])
                    .map(str::trim)
                    .filter(|t| !t.is_empty())
                    .map(String::from)
                    .collect();
                for (name, r) in &e.binaries {
                    match r.and_then(|r| binaries.get(r)) {
                        Some(d) => {
                            let data = (d.len() <= files.room()).then(|| d.to_vec());
                            files.add(&mut imported, &mut out.warnings, idx, name, data);
                        }
                        None => out.warnings.push(ImportWarning {
                            row_or_index: idx,
                            code: "ATTACHMENT_MISSING".into(),
                            detail: name.clone(),
                        }),
                    }
                }
                out.items.push(imported);
            }
            (Some("Root" | "Group"), "Group") => {
                groups.pop();
            }
            _ => {}
        }
    }
    if !path.is_empty() || !root {
        return Err(bad());
    }
    Ok(out)
}

/// The folder path of the innermost group; the root group is not part of it.
fn folder(groups: &[(String, bool)]) -> String {
    let names: Vec<&str> = groups.iter().skip(1).map(|g| g.0.as_str()).collect();
    names.join("/")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stream() -> ChaCha20 {
        ChaCha20::new_from_slices(&[0; 32], &[0; 12]).unwrap()
    }

    fn xml(entries: &str) -> String {
        format!(
            "<KeePassFile><Meta/><Root><Group><Name>Root</Name>{entries}</Group></Root></KeePassFile>"
        )
    }

    fn parsed(doc: &str) -> Result<ImportResult, CoreError> {
        parse(doc, stream(), &[], 1 << 20)
    }

    #[test]
    fn key_files_in_every_keepass_format() {
        let k: Vec<u8> = (0..32).collect();
        let v1 = format!(
            "<?xml version=\"1.0\"?><KeyFile><Meta><Version>1.00</Version></Meta><Key><Data>{}</Data></Key></KeyFile>",
            B64.encode(&k)
        );
        let hex: String = k.iter().map(|b| format!("{b:02X}")).collect();
        for file in [v1.into_bytes(), k.clone(), hex.into_bytes()] {
            assert_eq!(&*key_file_key(&file).unwrap(), k.as_slice());
        }
        let other = b"not a key file format".to_vec();
        assert_eq!(
            *key_file_key(&other).unwrap(),
            <[u8; 32]>::from(Sha256::digest(&other))
        );
        // A v2 file whose check bytes do not match is the wrong key.
        let v2 = format!(
            "<KeyFile><Meta><Version>2.0</Version></Meta><Key><Data Hash=\"00000000\">{}</Data></Key></KeyFile>",
            "AB".repeat(32)
        );
        assert_eq!(key_file_key(v2.as_bytes()).err(), Some(CoreError::Decrypt));
    }

    #[test]
    fn more_than_50000_entries_are_refused_whole() {
        let doc = xml(
            &"<Entry><String><Key>Title</Key><Value>x</Value></String></Entry>".repeat(100_000),
        );
        assert_eq!(parsed(&doc).err(), Some(CoreError::ImportTooLarge));
        let groups = xml(&"<Group><Name>g</Name></Group>".repeat(MAX_ITEMS + 1));
        assert_eq!(parsed(&groups).err(), Some(CoreError::ImportTooLarge));
    }

    #[test]
    fn broken_xml_is_a_format_error() {
        for doc in [
            xml("<Entry><String></Entry>"),
            xml("<Entry>").replace("</KeePassFile>", ""),
            xml("<Entry><String><Key>Title</Key><Value>&bogus;</Value></String></Entry>"),
            xml("<Entry><String><Key>P</Key><Value Protected=\"True\">!!</Value></String></Entry>"),
            "<Other/>".into(),
            String::new(),
        ] {
            assert_eq!(
                parsed(&doc).err(),
                Some(CoreError::ImportFormat(None)),
                "{doc}"
            );
        }
        assert!(parsed(&xml("")).unwrap().items.is_empty());
        // i64::MIN as a creation time is no time, not a panic.
        let t = "<Entry><String><Key>Title</Key><Value>t</Value></String>\
                 <Times><CreationTime>AAAAAAAAAIA=</CreationTime></Times></Entry>";
        assert_eq!(parsed(&xml(t)).unwrap().items[0].created_at, None);
    }

    #[test]
    fn gunzip_returns_what_was_packed_across_buffer_growth() {
        use std::io::Write;
        let plain: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        e.write_all(&plain).unwrap();
        assert_eq!(gunzip(&e.finish().unwrap()).unwrap().as_slice(), &plain[..]);
        let empty = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        assert!(gunzip(&empty.finish().unwrap()).unwrap().is_empty());
    }

    #[test]
    fn a_gzip_bomb_hits_the_unpacked_limit() {
        let mut c = flate2::Compress::new(flate2::Compression::fast(), false);
        let mut chunk = Vec::with_capacity(1 << 16);
        c.compress_vec(&vec![0u8; 1 << 20], &mut chunk, flate2::FlushCompress::Sync)
            .unwrap();
        let mut gz = vec![0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff];
        gz.extend(chunk.repeat(201));
        gz.extend([0x03, 0x00]);
        assert_eq!(gunzip(&gz).err(), Some(CoreError::ImportTooLarge));
    }

    fn dict(items: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = vec![0, 1];
        for (k, v) in items {
            out.push(if v.len() == 8 { 0x05 } else { 0x42 });
            out.extend((k.len() as u32).to_le_bytes());
            out.extend(k.as_bytes());
            out.extend((v.len() as u32).to_le_bytes());
            out.extend(*v);
        }
        out.push(0);
        out
    }

    #[test]
    fn kdf_parameters_beyond_the_bounds_are_refused_before_deriving() {
        let salt = [7u8; 32];
        let argon = |m: u64, i: u64| {
            dict(&[
                ("$UUID", &ARGON2ID),
                ("S", &salt),
                ("M", &m.to_le_bytes()),
                ("I", &i.to_le_bytes()),
                ("P", &1u32.to_le_bytes()),
                ("V", &0x13u32.to_le_bytes()),
            ])
        };
        assert_eq!(
            transform(&argon(2 << 30, 2), &[0; 32]).err(),
            Some(CoreError::KdfParams)
        );
        // Each bound alone holds, together they are too much work.
        assert_eq!(
            transform(&argon(1 << 30, 1000), &[0; 32]).err(),
            Some(CoreError::KdfParams)
        );
        assert_eq!(argon_bounds(1 << 30, 16, 4), Ok(()));
        assert_eq!(argon_bounds(1 << 30, 17, 4), Err(CoreError::KdfParams));
        assert_eq!(argon_bounds(64 << 20, 256, 8), Ok(()));
        assert_eq!(argon_bounds(64 << 20, 1000, 8), Err(CoreError::KdfParams));
        let aes = dict(&[
            ("$UUID", &AES_KDF),
            ("S", &salt),
            ("R", &(1u64 << 40).to_le_bytes()),
        ]);
        assert_eq!(transform(&aes, &[0; 32]).err(), Some(CoreError::KdfParams));
        let twofish_kdf = dict(&[("$UUID", &[0; 16]), ("S", &salt)]);
        assert_eq!(
            transform(&twofish_kdf, &[0; 32]).err(),
            Some(CoreError::ImportUnsupported)
        );
    }
}
