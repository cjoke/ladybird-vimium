#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$REPO_DIR"

VERSION="$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')"
OUT_DIR="$REPO_DIR/dist"
OUT_FILE="$OUT_DIR/ladybird-vimium-${VERSION}.zip"

mkdir -p "$OUT_DIR"
rm -f "$OUT_FILE"

zip -q -r "$OUT_FILE" \
    manifest.json \
    background.js \
    content.js \
    options.html \
    options.css \
    options.js \
    LICENSE

echo "Packaged: $OUT_FILE"
