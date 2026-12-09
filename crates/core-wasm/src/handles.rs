//! Private keys never leave WASM memory: JS only holds opaque `u32` handles.

use std::cell::RefCell;
use std::collections::HashMap;

use wirevault_core::crypto::Secret32;

struct Store {
    next: u32,
    keys: HashMap<u32, Secret32>,
}

thread_local! {
    static KEYS: RefCell<Store> = RefCell::new(Store { next: 1, keys: HashMap::new() });
}

/// IDs start at 1 and are never reused within a session.
pub fn insert(key: Secret32) -> u32 {
    KEYS.with_borrow_mut(|s| {
        let id = s.next;
        s.next += 1;
        s.keys.insert(id, key);
        id
    })
}

/// Runs `f` with the key; `None` for an unknown or released handle.
pub fn with<T>(handle: u32, f: impl FnOnce(&[u8; 32]) -> T) -> Option<T> {
    KEYS.with_borrow(|s| s.keys.get(&handle).map(|k| f(k)))
}

pub fn contains(handle: u32) -> bool {
    KEYS.with_borrow(|s| s.keys.contains_key(&handle))
}

/// Dropping the `Zeroizing` wipes the key.
pub fn remove(handle: u32) {
    KEYS.with_borrow_mut(|s| {
        s.keys.remove(&handle);
    });
}

pub fn clear() {
    KEYS.with_borrow_mut(|s| s.keys.clear());
}
