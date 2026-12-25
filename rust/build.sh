#!/bin/sh
# Builds the core for JavaScript: in `target/js/web` for the browser, and in `target/js/node` for
# the tests, with the exporters and what only the server uses.
# It needs the target `wasm32-unknown-unknown` and `wasm-bindgen-cli`, of the version in Cargo.lock.
set -eu
cd "$(dirname "$0")"

build() {
  cargo build --quiet --profile wasm --target wasm32-unknown-unknown -p onesight-wasm $3
  wasm-bindgen --remove-name-section --remove-producers-section --target "$2" --out-dir "target/js/$1" target/wasm32-unknown-unknown/wasm/onesight_wasm.wasm
  echo "{ \"type\": \"$4\" }" > "target/js/$1/package.json"
}
build web web "" module
build node nodejs "--features tests" commonjs
