uniffi::setup_scaffolding!();

use std::time::Instant;
use wirevault_core::crypto::{KdfParams, derive_key};

/// The crypto-v1 vector: Argon2id with the core's defaults (65536/3/1).
/// Returns "<key hex> <ms per run, warm-up first>".
#[uniffi::export]
pub fn argon2id_vector(runs: u32) -> String {
    let salt: Vec<u8> = (0x31..=0x40).collect();
    let mut key = String::new();
    let mut ms = Vec::new();
    for _ in 0..=runs {
        let start = Instant::now();
        let k = derive_key("correct horse battery staple", &salt, KdfParams::default()).unwrap();
        ms.push(start.elapsed().as_millis().to_string());
        key = k.iter().map(|b| format!("{b:02x}")).collect();
    }
    format!("{key} {}", ms.join(","))
}

/// The same off the JS thread: a thread derives, the Promise resolves when
/// it is done.
#[uniffi::export]
pub async fn argon2id_vector_async(runs: u32) -> String {
    use std::sync::{Arc, Mutex};
    use std::task::{Poll, Waker};
    let slot = Arc::new(Mutex::new((None::<String>, None::<Waker>)));
    let done = slot.clone();
    std::thread::spawn(move || {
        let result = argon2id_vector(runs);
        let mut slot = done.lock().unwrap();
        slot.0 = Some(result);
        if let Some(waker) = slot.1.take() {
            waker.wake();
        }
    });
    std::future::poll_fn(move |cx| {
        let mut slot = slot.lock().unwrap();
        match slot.0.take() {
            Some(result) => Poll::Ready(result),
            None => {
                slot.1 = Some(cx.waker().clone());
                Poll::Pending
            }
        }
    })
    .await
}
