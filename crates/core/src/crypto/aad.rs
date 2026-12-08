//! AAD encoding: `domain || 0x00 || for each field: u32 BE length || bytes`.
//! Numbers are u32 big-endian (4 bytes).

fn encode(domain: &str, fields: &[&[u8]]) -> Vec<u8> {
    let mut out = domain.as_bytes().to_vec();
    out.push(0);
    for f in fields {
        out.extend_from_slice(&(f.len() as u32).to_be_bytes());
        out.extend_from_slice(f);
    }
    out
}

pub fn item_blob(item_id: &str, item_key_version: u32, schema_version: u32) -> Vec<u8> {
    encode(
        "wirevault/item-blob/v1",
        &[
            item_id.as_bytes(),
            &item_key_version.to_be_bytes(),
            &schema_version.to_be_bytes(),
        ],
    )
}

pub fn item_key(vault_id: &str, vault_key_version: u32) -> Vec<u8> {
    encode(
        "wirevault/item-key/v1",
        &[vault_id.as_bytes(), &vault_key_version.to_be_bytes()],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aad_item_blob_encoding() {
        assert_eq!(
            hex::encode(item_blob("i1", 2, 1)),
            "776972657661756c742f6974656d2d626c6f622f76310000000002693100000004000000020000000400000001"
        );
    }
}
