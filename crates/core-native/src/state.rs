//! The open keys and block streams, as core-wasm's `handles.rs` and the
//! worker's `fileStreams.ts`: JS only holds `u32` ids. Ids start at 1 and are
//! never reused within a process.

use std::collections::BTreeMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use wirevault_core::crypto::Secret32;
use wirevault_core::crypto::block::{BlockReader, BlockWriter};

pub enum Stream {
    /// The handle of the key it copied: it refuses to work once that is released.
    Writer(u32, BlockWriter),
    Reader(u32, BlockReader),
}

pub struct State {
    next_key: u32,
    /// `Secret32` wipes itself on drop.
    keys: BTreeMap<u32, Secret32>,
    /// The worker's account handle: a new unlock frees the previous one.
    pub active: Option<u32>,
    next_stream: u32,
    pub streams: BTreeMap<u32, Stream>,
}

static STATE: Mutex<State> = Mutex::new(State {
    next_key: 1,
    keys: BTreeMap::new(),
    active: None,
    next_stream: 1,
    streams: BTreeMap::new(),
});

pub fn state() -> MutexGuard<'static, State> {
    STATE.lock().unwrap_or_else(PoisonError::into_inner)
}

impl State {
    pub fn insert(&mut self, key: Secret32) -> u32 {
        let id = self.next_key;
        self.next_key += 1;
        self.keys.insert(id, key);
        id
    }

    pub fn key(&self, handle: u32) -> Option<&[u8; 32]> {
        self.keys.get(&handle).map(|k| &**k)
    }

    pub fn remove(&mut self, handle: u32) {
        self.keys.remove(&handle);
    }

    /// `lockAll`: every key, and the streams with their key copies.
    pub fn clear(&mut self) {
        self.keys.clear();
        self.streams.clear();
        self.active = None;
    }

    pub fn open_stream(&mut self, stream: Stream) -> u32 {
        let id = self.next_stream;
        self.next_stream += 1;
        self.streams.insert(id, stream);
        id
    }
}
