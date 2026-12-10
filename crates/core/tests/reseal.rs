use wirevault_core::CoreError;
use wirevault_core::crypto::random_key;
use wirevault_core::crypto::vault::{open_item_blob, reseal_item_blob, seal_item_blob};

#[test]
fn reseal_item_blob_round_trip_old_key_cannot_open_new() {
    let (old, new) = (random_key().unwrap(), random_key().unwrap());
    let e = seal_item_blob(&old, "i1", 1, b"secret").unwrap();
    let r = reseal_item_blob(&old, &new, &e, "i1", 1, 2, 1).unwrap();
    assert_ne!(r, e);
    assert_eq!(&*open_item_blob(&new, &r, "i1", 2, 1).unwrap(), b"secret");
    assert_eq!(
        open_item_blob(&old, &r, "i1", 2, 1).unwrap_err(),
        CoreError::Decrypt
    );
    assert_eq!(
        open_item_blob(&new, &r, "i1", 1, 1).unwrap_err(),
        CoreError::Decrypt
    );
}

#[test]
fn reseal_item_blob_wrong_old_key_fails_without_output() {
    let (old, new) = (random_key().unwrap(), random_key().unwrap());
    let e = seal_item_blob(&old, "i1", 1, b"secret").unwrap();
    for (k, id, v) in [(&new, "i1", 1), (&old, "i2", 1), (&old, "i1", 3)] {
        assert_eq!(
            reseal_item_blob(k, &new, &e, id, v, 2, 1).unwrap_err(),
            CoreError::Decrypt
        );
    }
}
