#!/usr/bin/env sh
set -e

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
ROOT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
OUT_FILE=$(mktemp)
cleanup() {
  rm -f "$OUT_FILE"
}
trap cleanup EXIT

PARAGRAPH_FILE="$SCRIPT_DIR/skip-filled-para.txt" \
  node "$ROOT_DIR/fill-subs.mjs" \
  -i "$SCRIPT_DIR/skip-filled-input.tsv" \
  -o "$OUT_FILE"

diff -u "$SCRIPT_DIR/skip-filled-expected.tsv" "$OUT_FILE"

echo "ok"
