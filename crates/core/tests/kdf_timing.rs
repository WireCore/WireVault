//! Native reference for the Argon2id timing the browsers report in the web
//! spike. Run by hand: `cargo test --release -p wirevault-core --test
//! kdf_timing -- --ignored --nocapture`.

use std::time::Instant;
use wirevault_core::crypto::{KdfParams, derive_key};

#[test]
#[ignore = "timing measurement, run by hand in release mode"]
fn native_default_params_timing() {
    let salt = [7u8; 16];
    // The first run warms the allocator and page faults, as in the browser.
    derive_key("correct horse battery staple", &salt, KdfParams::default()).unwrap();
    let runs: Vec<f64> = (0..5)
        .map(|_| {
            let start = Instant::now();
            derive_key("correct horse battery staple", &salt, KdfParams::default()).unwrap();
            start.elapsed().as_secs_f64() * 1000.0
        })
        .collect();
    println!("argon2id native 65536/3/1 ms per run: {runs:.1?}");
}
