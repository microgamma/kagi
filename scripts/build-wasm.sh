#!/bin/sh
# Builds the core for the browser into web/src/wasm/kagi.wasm. Plain cargo:
# no wasm-bindgen, no wasm-pack.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cargo build --manifest-path "$root/Cargo.toml" -p kagi-wasm \
  --target wasm32-unknown-unknown --release --locked
mkdir -p "$root/web/src/wasm"
cp "$root/target/wasm32-unknown-unknown/release/kagi_wasm.wasm" "$root/web/src/wasm/kagi.wasm"
