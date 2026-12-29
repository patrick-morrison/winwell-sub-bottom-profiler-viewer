#!/bin/sh
# Rebuild sbp.wasm, then stamp a new version on every file the page loads.
set -e
cd "$(dirname "$0")"
flag=$(printf '\037')
CARGO_ENCODED_RUSTFLAGS="-Ctarget-feature=+simd128$flag--remap-path-prefix=$HOME=~$flag--remap-path-prefix=$PWD=." \
  cargo build --release --lib --target wasm32-unknown-unknown
cp target/wasm32-unknown-unknown/release/sbp_raw.wasm ../sbp.wasm
cd ..
v=$(cat sbp.wasm ./*.js style.css examples/index.json examples/*/lines.json examples/*/*.gz examples/*/labels.json examples/*/multibeam.txt examples/*/sections/*.gz | shasum | cut -c1-8)
sed -i.bak -E "s/\?v=[0-9a-f]+/?v=$v/g" index.html && rm index.html.bak
echo "version $v"
