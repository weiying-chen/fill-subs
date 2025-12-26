#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";

const MAX_CHARS = Number(process.env.MAX_CHARS ?? 55);

// If you want to read paragraph from a file instead of clipboard, set PARAGRAPH_FILE=/path/to/file
const PARAGRAPH_FILE = process.env.PARAGRAPH_FILE ?? "";

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
  });
}

function getClipboardText() {
  // Prefer Wayland
  let r = spawnSync("wl-paste", ["-n"], { encoding: "utf8" });
  if (r.status === 0 && r.stdout.trim()) return r.stdout;

  // X11 fallback
  r = spawnSync("xclip", ["-o", "-selection", "clipboard"], { encoding: "utf8" });
  if (r.status === 0 && r.stdout.trim()) return r.stdout;

  r = spawnSync("xsel", ["--clipboard", "--output"], { encoding: "utf8" });
  if (r.status === 0 && r.stdout.trim()) return r.stdout;

  return "";
}

function normalizeParagraph(s) {
  return s.replace(/\r?\n+/g, " ").replace(/[ \t]+/g, " ").trim();
}

const CONJ_RE = /\b(and|but|so|because)\b/i;

function splitOnConjunction(s) {
  // Split BEFORE conjunctions; keep conjunction with the following chunk.
  // "..., and ..." => ["...,", "and ..."]
  const out = [];
  let rest = s;

  while (true) {
    const m = CONJ_RE.exec(rest);
    if (!m) break;

    const idx = m.index;
    if (idx > 0) {
      const before = rest.slice(0, idx).trimEnd();
      const after = rest.slice(idx).trimStart();
      if (before && after) {
        out.push(before);
        rest = after;
        continue;
      }
    }
    break;
  }

  out.push(rest.trim());
  return out.filter(Boolean);
}

function splitOnCommas(s) {
  // Split AFTER commas/;/:, keep punctuation attached to previous chunk.
  return s
    .split(/(?<=[,;:])\s+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function buildChunks(paragraph) {
  // Only the rules you asked for:
  // 1) split on commas/;/: (after punctuation)
  // 2) split on conjunctions (before and/but/so/because)
  return splitOnCommas(paragraph)
    .flatMap(splitOnConjunction)
    .map((x) => x.trim())
    .filter(Boolean);
}

function wrapToLines(text, maxChars) {
  // Greedy wrap on spaces; hard-split long tokens if needed
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";

  for (const tok of tokens) {
    const cand = line ? `${line} ${tok}` : tok;

    if (cand.length <= maxChars) {
      line = cand;
      continue;
    }

    if (line) lines.push(line);
    line = "";

    if (tok.length <= maxChars) {
      line = tok;
      continue;
    }

    let rest = tok;
    while (rest.length > maxChars) {
      lines.push(rest.slice(0, maxChars));
      rest = rest.slice(maxChars);
    }
    line = rest;
  }

  if (line) lines.push(line);
  return lines;
}

function parseTsvLines(tsv) {
  const lines = tsv.split(/\r?\n/).filter((l) => l.trim().length);
  return lines.map((l) => {
    const cols = l.split("\t");
    return { raw: l, cols };
  });
}

function isTimestampRow(cols) {
  // Expect at least 3 columns: start, end, text (your "1/2/3" marker is col[2])
  return (
    cols.length >= 3 &&
    /^\d\d:\d\d:\d\d:\d\d$/.test(cols[0] ?? "") &&
    /^\d\d:\d\d:\d\d:\d\d$/.test(cols[1] ?? "")
  );
}

const inputTsv = await readStdin();
const rows = parseTsvLines(inputTsv);

let paragraph = "";
if (PARAGRAPH_FILE) {
  paragraph = normalizeParagraph(await readFile(PARAGRAPH_FILE, "utf8"));
} else {
  paragraph = normalizeParagraph(getClipboardText());
}

if (!paragraph) {
  process.stderr.write(
    "No paragraph found. Copy your English paragraph to clipboard (wl-paste/xclip/xsel), then run again.\n"
  );
  process.stdout.write(inputTsv);
  process.exit(0);
}

let chunks = buildChunks(paragraph);

const outLines = [];
for (const r of rows) {
  const cols = r.cols;

  if (!isTimestampRow(cols)) {
    outLines.push(r.raw);
    continue;
  }

  // Keep timestamp row as-is (keeps your 1/2/3 marker).
  outLines.push(r.raw);

  const chunk = chunks.shift();
  if (!chunk) continue;

  // Put this chunk "under" the timestamp row, wrapped to MAX_CHARS.
  const wrapped = wrapToLines(chunk, MAX_CHARS);
  for (const line of wrapped) {
    outLines.push(line);
  }
}

process.stdout.write(outLines.join("\n") + "\n");

if (chunks.length) {
  process.stderr.write("\nLeftover text (didn't fit in selected timestamps):\n");
  process.stderr.write(chunks.join(" ") + "\n");
}

