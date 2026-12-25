#!/bin/sh
# Builds the core for JavaScript in `rust/target/js`.
# It needs the target `wasm32-unknown-unknown` and `wasm-bindgen-cli`, of the version in Cargo.lock.
set -eu
cd "$(dirname "$0")"
cargo build --quiet --profile wasm --target wasm32-unknown-unknown -p onesight-wasm
wasm-bindgen --remove-name-section --remove-producers-section --target "${1:-nodejs}" --out-dir target/js target/wasm32-unknown-unknown/wasm/onesight_wasm.wasm
echo '{ "type": "commonjs" }' > target/js/package.json
