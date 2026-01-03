#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises"
import { spawnSync } from "node:child_process"

const MAX_CHARS = Number(process.env.MAX_CHARS ?? 55)
const LIMIT = Math.max(1, MAX_CHARS - 1) // strictly under MAX_CHARS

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

const SUBORD_RE = /\b(that)\b/i
const CONJ_RE = /\b(and|but|so|because)\b/i
const SENT_END = new Set([".", "?", "!"])
// Tier 2 includes em dash (—). We also treat "--" as an em dash.
const CLAUSE_PUNCT = new Set([",", ";", ":", "—"])

function isWordChar(ch) {
  return /[A-Za-z0-9_]/.test(ch)
}

function findRightmostSentenceEnd(window) {
  for (let i = window.length - 1; i >= 0; i--) {
    const ch = window[i]
    if (!SENT_END.has(ch)) continue

    const cut = i + 1
    const left = window.slice(0, cut).trimEnd()
    const right = window.slice(cut).trimStart()
    if (left && right) return cut
  }
  return -1
}

function findRightmostClausePunct(window) {
  for (let i = window.length - 1; i >= 0; i--) {
    const ch = window[i]

    // Treat "--" as clause punctuation, cut after it.
    if (ch === "-" && window[i - 1] === "-") {
      const cut = i + 1 // include both hyphens
      const left = window.slice(0, cut).trimEnd()
      const right = window.slice(cut).trimStart()
      if (left && right) return cut
      i-- // skip the other "-"
      continue
    }

    if (!CLAUSE_PUNCT.has(ch)) continue

    const cut = i + 1
    const left = window.slice(0, cut).trimEnd()
    const right = window.slice(cut).trimStart()
    if (left && right) return cut
  }
  return -1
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

function findRightmostSubordinatorStart(window) {
  // Find the rightmost subordinator start and cut BEFORE it.
  let best = -1
  const re = new RegExp(SUBORD_RE.source, "gi")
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

function findBestCut(window) {
  // Tier 1: sentence end (.?!), cut after
  {
    const cut = findRightmostSentenceEnd(window)
    if (cut >= 0) return cut
  }

  // Tier 2: clause punctuation (,;:— or "--"), cut after
  {
    const cut = findRightmostClausePunct(window)
    if (cut >= 0) return cut
  }

  // Tier 3: subordinator, cut before
  {
    const cut = findRightmostSubordinatorStart(window)
    if (cut >= 0) return cut
  }

  // Tier 4: conjunction, cut before
  {
    const cut = findRightmostConjunctionStart(window)
    if (cut >= 0) return cut
  }

  // Tier 5: last space
  {
    const cut = findRightmostSpace(window)
    if (cut >= 0) return cut
  }

  // Tier 6: hard cut at end of window
  return window.length
}

function takeLine(text) {
  // Returns { line, rest }, where line.length <= LIMIT (strictly under MAX_CHARS)
  let s = text.trimStart()
  if (!s) return { line: "", rest: "" }

  if (s.length <= LIMIT) {
    return { line: s.trimEnd(), rest: "" }
  }

  // Consider only the next LIMIT characters as our candidate window.
  // IMPORTANT: Do NOT trim trailing whitespace here, or we can lose a space
  // at the LIMIT boundary and glue words together (e.g., "stayedlonger").
  const window = s.slice(0, LIMIT)

  const cut = findBestCut(window)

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
