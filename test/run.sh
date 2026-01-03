#!/usr/bin/env sh
set -e

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
ROOT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
OUT_FILE=$(mktemp)
OUT_FILE_INLINE=$(mktemp)
cleanup() {
  rm -f "$OUT_FILE"
  rm -f "$OUT_FILE_INLINE"
}
trap cleanup EXIT

PARAGRAPH_FILE="$SCRIPT_DIR/skip-filled-para.txt" \
  node "$ROOT_DIR/fill-subs.mjs" \
  -i "$SCRIPT_DIR/skip-filled-input.tsv" \
  -o "$OUT_FILE"

diff -u "$SCRIPT_DIR/skip-filled-expected.tsv" "$OUT_FILE"

PARAGRAPH_FILE="$SCRIPT_DIR/skip-filled-para.txt" \
  node "$ROOT_DIR/fill-subs.mjs" \
  --inline \
  -i "$SCRIPT_DIR/skip-filled-input.tsv" \
  -o "$OUT_FILE_INLINE"

diff -u "$SCRIPT_DIR/skip-filled-inline-expected.tsv" "$OUT_FILE_INLINE"

echo "ok"
