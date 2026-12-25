#!/bin/sh
# Builds the core for JavaScript in `rust/target/js`: with the exporters for the tests, which
# run in Node, and without them for another target of wasm-bindgen, as `web`.
# It needs the target `wasm32-unknown-unknown` and `wasm-bindgen-cli`, of the version in Cargo.lock.
set -eu
cd "$(dirname "$0")"
target="${1:-nodejs}"
cargo build --quiet --profile wasm --target wasm32-unknown-unknown -p onesight-wasm $([ "$target" = nodejs ] && echo --features export)
wasm-bindgen --remove-name-section --remove-producers-section --target "$target" --out-dir target/js target/wasm32-unknown-unknown/wasm/onesight_wasm.wasm
echo '{ "type": "commonjs" }' > target/js/package.json
