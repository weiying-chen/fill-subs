#!/usr/bin/env sh
set -e

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
ROOT_DIR=$(cd "$SCRIPT_DIR/.." && pwd)
OUT_FILE_STRONG=$(mktemp)
OUT_FILE_SEMI=$(mktemp)
OUT_FILE_CONJ=$(mktemp)
OUT_FILE_THAT=$(mktemp)
OUT_FILE_SPACE=$(mktemp)
OUT_FILE_QUOTE=$(mktemp)
cleanup() {
  rm -f "$OUT_FILE_STRONG"
  rm -f "$OUT_FILE_SEMI"
  rm -f "$OUT_FILE_CONJ"
  rm -f "$OUT_FILE_THAT"
  rm -f "$OUT_FILE_SPACE"
  rm -f "$OUT_FILE_QUOTE"
}
trap cleanup EXIT

PARAGRAPH_FILE="$SCRIPT_DIR/priority-strong-para.txt" \
  node "$ROOT_DIR/fill-subs.mjs" \
  -i "$SCRIPT_DIR/priority-strong-input.tsv" \
  -o "$OUT_FILE_STRONG"

diff -u "$SCRIPT_DIR/priority-strong-expected.tsv" "$OUT_FILE_STRONG"

MAX_LEN=20 PARAGRAPH_FILE="$SCRIPT_DIR/priority-semicolon-para.txt" \
  node "$ROOT_DIR/fill-subs.mjs" \
  -i "$SCRIPT_DIR/priority-semicolon-input.tsv" \
  -o "$OUT_FILE_SEMI"

diff -u "$SCRIPT_DIR/priority-semicolon-expected.tsv" "$OUT_FILE_SEMI"

MAX_LEN=30 PARAGRAPH_FILE="$SCRIPT_DIR/priority-conjunction-para.txt" \
  node "$ROOT_DIR/fill-subs.mjs" \
  -i "$SCRIPT_DIR/priority-conjunction-input.tsv" \
  -o "$OUT_FILE_CONJ"

diff -u "$SCRIPT_DIR/priority-conjunction-expected.tsv" "$OUT_FILE_CONJ"

MAX_LEN=25 PARAGRAPH_FILE="$SCRIPT_DIR/priority-that-para.txt" \
  node "$ROOT_DIR/fill-subs.mjs" \
  -i "$SCRIPT_DIR/priority-that-input.tsv" \
  -o "$OUT_FILE_THAT"

diff -u "$SCRIPT_DIR/priority-that-expected.tsv" "$OUT_FILE_THAT"

MAX_LEN=12 PARAGRAPH_FILE="$SCRIPT_DIR/priority-space-para.txt" \
  node "$ROOT_DIR/fill-subs.mjs" \
  -i "$SCRIPT_DIR/priority-space-input.tsv" \
  -o "$OUT_FILE_SPACE"

diff -u "$SCRIPT_DIR/priority-space-expected.tsv" "$OUT_FILE_SPACE"

MAX_LEN=31 PARAGRAPH_FILE="$SCRIPT_DIR/priority-quote-para.txt" \
  node "$ROOT_DIR/fill-subs.mjs" \
  -i "$SCRIPT_DIR/priority-quote-input.tsv" \
  -o "$OUT_FILE_QUOTE"

diff -u "$SCRIPT_DIR/priority-quote-expected.tsv" "$OUT_FILE_QUOTE"

echo "ok"
