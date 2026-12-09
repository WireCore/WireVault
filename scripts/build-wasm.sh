#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo build -p wirevault-core-wasm --target wasm32-unknown-unknown --release
wasm-bindgen --target web --out-dir packages/core-wasm/pkg --out-name core \
	target/wasm32-unknown-unknown/release/wirevault_core_wasm.wasm
