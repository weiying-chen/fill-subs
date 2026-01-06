#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises"
import { spawnSync } from "node:child_process"

const MAX_LEN = Number(process.env.MAX_LEN ?? process.env.MAX_CHARS ?? 54)
const LIMIT = Math.max(1, MAX_LEN)

// Optional: bypass clipboard (useful for reproducible tests)
const PARAGRAPH_FILE = process.env.PARAGRAPH_FILE ?? ""

// Default: allow partial fill (editor-friendly). Overflow is silently ignored.
// Opt in to printing leftover text with SHOW_OVERFLOW=1 (note: Helix pipe will paste stderr too).
const SHOW_OVERFLOW = process.env.SHOW_OVERFLOW === "1"

function readStdin() {
  return new Promise((resolve) => {
    let data = ""
    process.stdin.setEncoding("utf8")
    process.stdin.on("data", (c) => (data += c))
    process.stdin.on("end", () => resolve(data))
  })
}

function getClipboardText() {
  // Prefer Wayland
  let r = spawnSync("wl-paste", ["-n"], { encoding: "utf8" })
  if (r.status === 0 && r.stdout.trim()) return r.stdout

  // X11 fallback
  r = spawnSync("xclip", ["-o", "-selection", "clipboard"], { encoding: "utf8" })
  if (r.status === 0 && r.stdout.trim()) return r.stdout

  r = spawnSync("xsel", ["--clipboard", "--output"], { encoding: "utf8" })
  if (r.status === 0 && r.stdout.trim()) return r.stdout

  // Windows fallback (PowerShell)
  r = spawnSync("pwsh", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], {
    encoding: "utf8",
  })
  if (r.status === 0 && r.stdout.trim()) return r.stdout

  r = spawnSync("powershell", ["-NoProfile", "-Command", "Get-Clipboard -Raw"], {
    encoding: "utf8",
  })
  if (r.status === 0 && r.stdout.trim()) return r.stdout

  return ""
}

function normalizeParagraph(s) {
  return s.replace(/\r?\n+/g, " ").replace(/[ \t]+/g, " ").trim()
}

function parseTsvLines(tsv) {
  const lines = tsv.split(/\r?\n/).filter((l) => l.trim().length)
  return lines.map((l) => {
    const cols = l.split("\t")
    return { raw: l, cols }
  })
}

function isTimestampRow(cols) {
  // Expect at least 3 columns: start, end, text (your "1/2/3" marker is col[2])
  return (
    cols.length >= 3 &&
    /^\d\d:\d\d:\d\d:\d\d$/.test(cols[0] ?? "") &&
    /^\d\d:\d\d:\d\d:\d\d$/.test(cols[1] ?? "")
  )
}

const STRONG_PUNCT = new Set([".", "?", "!", ":", "—"])
const SEMICOLON_PUNCT = new Set([";"])
const COMMA_PUNCT = new Set([","])
const CONJ_RE = /\b(and|but|or|so|yet|for|nor)\b/i
const THAT_RE = /\b(that)\b/i
const QUOTE_CHARS = new Set(["\""])

function findRightmostStrongPunct(window) {
  for (let i = window.length - 1; i >= 0; i--) {
    const ch = window[i]

    // Treat "--"/"---" as strong punctuation, cut after the run.
    if (ch === "-" && window[i - 1] === "-") {
      const cut = i + 1
      const left = window.slice(0, cut).trimEnd()
      const right = window.slice(cut).trimStart()
      if (left && right) return cut
      i--
      continue
    }

    if (!STRONG_PUNCT.has(ch)) continue

    const cut = i + 1
    const left = window.slice(0, cut).trimEnd()
    const right = window.slice(cut).trimStart()
    if (left && right) return cut
  }
  return -1
}

function findRightmostPunct(window, punctSet) {
  for (let i = window.length - 1; i >= 0; i--) {
    const ch = window[i]
    if (!punctSet.has(ch)) continue

    const cut = i + 1
    const left = window.slice(0, cut).trimEnd()
    const right = window.slice(cut).trimStart()
    if (left && right) return cut
  }
  return -1
}

function isWordChar(ch) {
  return /[A-Za-z0-9_]/.test(ch)
}

function isQuoteChar(ch) {
  return QUOTE_CHARS.has(ch)
}

function isPunctForQuote(ch) {
  return STRONG_PUNCT.has(ch) || SEMICOLON_PUNCT.has(ch) || COMMA_PUNCT.has(ch) || ch === "-"
}

function findRightmostConjunctionStart(window) {
  // Find the rightmost conjunction start and cut BEFORE it.
  let best = -1
  const re = new RegExp(CONJ_RE.source, "gi")
  let m
  while ((m = re.exec(window)) !== null) {
    const start = m.index
    const end = start + m[0].length

    const prev = window[start - 1] ?? ""
    const next = window[end] ?? ""

    // Avoid matching inside words.
    if ((prev && isWordChar(prev)) || (next && isWordChar(next))) continue

    const left = window.slice(0, start).trimEnd()
    const right = window.slice(start).trimStart()
    if (left && right) best = start
  }
  return best
}

function findRightmostThatStart(window) {
  // Find the rightmost "that" start and cut BEFORE it.
  let best = -1
  const re = new RegExp(THAT_RE.source, "gi")
  let m
  while ((m = re.exec(window)) !== null) {
    const start = m.index
    const end = start + m[0].length

    const prev = window[start - 1] ?? ""
    const next = window[end] ?? ""

    // Avoid matching inside words.
    if ((prev && isWordChar(prev)) || (next && isWordChar(next))) continue

    const left = window.slice(0, start).trimEnd()
    const right = window.slice(start).trimStart()
    if (left && right) best = start
  }
  return best
}

function findRightmostSpace(window) {
  for (let i = window.length - 1; i >= 0; i--) {
    if (window[i] !== " ") continue

    const cut = i + 1
    const left = window.slice(0, cut).trimEnd()
    const right = window.slice(cut).trimStart()
    if (left && right) return cut
  }
  return -1
}

function adjustCutForTrailingQuote(window, cut) {
  if (cut <= 0) return cut
  if (!isPunctForQuote(window[cut - 1])) return cut

  let i = cut
  while (i < window.length && isQuoteChar(window[i])) i++
  return i
}

function findBestCut(window) {
  // Priority 1: strong punctuation (.?!, "—", ":", or "--/---"), cut after.
  {
    const cut = findRightmostStrongPunct(window)
    if (cut >= 0) return cut
  }

  // Priority 2: semicolon, cut after.
  {
    const cut = findRightmostPunct(window, SEMICOLON_PUNCT)
    if (cut >= 0) return cut
  }

  // Priority 3: comma, cut after.
  {
    const cut = findRightmostPunct(window, COMMA_PUNCT)
    if (cut >= 0) return cut
  }

  // Priority 4: conjunction, cut before.
  {
    const cut = findRightmostConjunctionStart(window)
    if (cut >= 0) return cut
  }

  // Priority 5: "that", cut before.
  {
    const cut = findRightmostThatStart(window)
    if (cut >= 0) return cut
  }

  // Priority 6: last space, cut after.
  {
    const cut = findRightmostSpace(window)
    if (cut >= 0) return cut
  }

  // Fallback: hard cut at end of window.
  return window.length
}

function takeLine(text) {
  // Returns { line, rest }, where line.length <= LIMIT (max allowed length)
  let s = text.trimStart()
  if (!s) return { line: "", rest: "" }

  if (s.length <= LIMIT) {
    return { line: s.trimEnd(), rest: "" }
  }

  // Consider only the next LIMIT characters as our candidate window.
  // IMPORTANT: Do NOT trim trailing whitespace here, or we can lose a space
  // at the LIMIT boundary and glue words together (e.g., "stayedlonger").
  const window = s.slice(0, LIMIT)

  const cut = adjustCutForTrailingQuote(window, findBestCut(window))

  const line = window.slice(0, cut).trimEnd()
  const rest = (window.slice(cut) + s.slice(LIMIT)).trimStart()

  if (!line) {
    // Safety: avoid empty output lines
    const hard = s.slice(0, LIMIT)
    return { line: hard.trimEnd(), rest: s.slice(LIMIT).trimStart() }
  }

  return { line, rest }
}

function parseArgs(argv) {
  const args = { inputFile: "", outputFile: "", inline: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === "-i" || a === "--in") {
      args.inputFile = argv[i + 1] ?? ""
      i++
      continue
    }
    if (a === "-o" || a === "--out") {
      args.outputFile = argv[i + 1] ?? ""
      i++
      continue
    }
    if (a === "--inline") {
      args.inline = true
      continue
    }
  }
  return args
}

const { inputFile, outputFile, inline } = parseArgs(process.argv.slice(2))

const inputTsv = inputFile ? await readFile(inputFile, "utf8") : await readStdin()
const rows = parseTsvLines(inputTsv)

let paragraph = ""
if (PARAGRAPH_FILE) {
  paragraph = normalizeParagraph(await readFile(PARAGRAPH_FILE, "utf8"))
} else {
  paragraph = normalizeParagraph(getClipboardText())
}

if (!paragraph) {
  const fallbackOutput = inputTsv
  process.stderr.write(
    "No paragraph found. Copy your English paragraph to clipboard (wl-paste/xclip/xsel), then run again.\n"
  )
  if (outputFile) {
    await writeFile(outputFile, fallbackOutput)
  } else {
    process.stdout.write(fallbackOutput)
  }
  process.exit(0)
}

let remaining = paragraph

const outLines = []
if (inline) {
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    const cols = r.cols

    if (!isTimestampRow(cols)) {
      outLines.push(r.raw)
      continue
    }

    // Keep timestamp row as-is (keeps your 1/2/3 marker).
    outLines.push(r.raw)

    const next = rows[i + 1]
    if (next && !isTimestampRow(next.cols)) {
      // Already has a subtitle line after this timestamp, so don't fill again.
      continue
    }

    if (!remaining) continue

    const { line, rest } = takeLine(remaining)
    remaining = rest

    if (line) outLines.push(line)
  }
} else {
  const prependLines = []
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    const cols = r.cols

    if (!isTimestampRow(cols)) continue

    const next = rows[i + 1]
    if (next && !isTimestampRow(next.cols)) {
      // Already has a subtitle line after this timestamp, so don't fill again.
      continue
    }

    if (!remaining) continue

    const { line, rest } = takeLine(remaining)
    remaining = rest

    if (line) prependLines.push(line)
  }

  outLines.push(...prependLines, ...rows.map((r) => r.raw))
}

const output = outLines.join("\n") + "\n"

if (outputFile) {
  await writeFile(outputFile, output)
} else {
  process.stdout.write(output)
}

if (remaining.trim() && SHOW_OVERFLOW) {
  process.stderr.write("\nLeftover text (didn't fit in selected timestamps):\n")
  process.stderr.write(remaining.trim() + "\n")
}
