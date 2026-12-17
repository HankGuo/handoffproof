#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
mkdir -p dist
for file in index.html style.css app.mjs engine.mjs demo.mjs contract-yaml.mjs receipt-format.mjs; do
  install -m 644 "$file" "dist/$file"
done
