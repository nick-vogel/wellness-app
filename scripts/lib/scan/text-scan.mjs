// The personal-string side of the export: the rewrite that swaps names for
// pseudonyms, and the denylist scan that runs after it on every shipped file.
//
// Two kinds of entry, in both the rewrite and the denylist, and a third that
// only the rewrite has:
// - `text`: a literal, matched case-insensitively anywhere (an email, a
//   domain, a team ID).
// - `word`: a name, matched as a whole word. Identifiers count as words split
//   at their case changes, so `sam`, `Sam's`, `samTargets`, `SAM_TARGETS` and
//   `memberSam` all hold the word, and `Katakana` does not. A plural with a
//   bare "s" counts too, and the rewrite keeps the "s".
// - `pattern`: a regular expression and its replacement, for a shape a
//   literal cannot swap, such as a markdown link to the private tracker.
//
// The scan reads a normalized copy of the text (NFKC, with format characters
// such as zero-width spaces removed and common Cyrillic and Greek lookalikes
// folded to Latin) and a decoded copy (\u, \x, HTML and percent escapes
// undone, \n and the like blanked), and looks for long `text` entries in
// base64. It is a net for mistakes, not proof against someone hiding a string
// on purpose: the allowlist and reading the diff before a push are the other
// two layers.

const CONFUSABLES = new Map(
  Object.entries({
    а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', к: 'k', ѕ: 's',
    ԁ: 'd', ɡ: 'g', һ: 'h', ӏ: 'l', ո: 'n', ν: 'v', ο: 'o', ι: 'i', κ: 'k', τ: 't', α: 'a',
    А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X',
    І: 'I', Ј: 'J', Ѕ: 'S', Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M',
    Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X',
  }),
)

export const normalizeForScan = (text) =>
  [...text.normalize('NFKC').replace(/\p{Cf}/gu, '')]
    .map((ch) => CONFUSABLES.get(ch) ?? ch)
    .join('')

const fromCodePoint = (hex, radix = 16) => {
  const n = parseInt(hex, radix)
  return Number.isFinite(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ''
}

export const decodeEscapes = (text) =>
  text
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_, h) => fromCodePoint(h))
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => fromCodePoint(h))
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => fromCodePoint(h))
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, h) => fromCodePoint(h))
    .replace(/&#([0-9]+);?/g, (_, d) => fromCodePoint(d, 10))
    .replace(/%([0-9a-fA-F]{2})/g, (_, h) => fromCodePoint(h))

// Otherwise the escape's letter joins the word after it: \nrobin reads as
// "nrobin". A space, not a line break, keeps the hit's line number.
const blankEscapes = (text) => text.replace(/\\[nrtbfv0aesSwWdDB]/g, ' ')

// A run of letters split at its case changes, so it can be put back exactly:
// "alexTargetNoteRaw" -> alex|Target|Note|Raw, "XMLParser" -> XML|Parser. The
// first branch keeps a capitals plural whole: "IDs" -> IDs, not I|Ds.
const PARTS = /\p{Lu}{2,}s(?!\p{Ll})|\p{Lu}+(?=\p{Lu}\p{Ll})|\p{Lu}?\p{Ll}+|\p{Lu}+|[^\p{Lu}\p{Ll}]+/gu
export const splitWords = (run) => {
  const parts = run.match(PARTS) ?? [run]
  return parts.join('') === run ? parts : [run]
}

const LETTER_RUNS = /\p{L}+/gu

const sameCase = (model, word) => {
  if (model.length > 1 && model === model.toUpperCase() && model !== model.toLowerCase()) {
    return word.toUpperCase()
  }
  if (model[0] !== model[0].toLowerCase()) return word[0].toUpperCase() + word.slice(1).toLowerCase()
  return word.toLowerCase()
}

// A package checksum (Subresource Integrity, as the lockfiles write it) is
// base64, so it can spell a name by chance, and changing it breaks the install.
// The rewrite leaves it alone and the scan reads past it. Only a hash of the
// exact length for its algorithm counts, so a longer run is still scanned.
const CHECKSUM_SOURCE =
  '\\b(?:sha1-[A-Za-z0-9+/]{27}=|sha256-[A-Za-z0-9+/]{43}=|sha384-[A-Za-z0-9+/]{64}|sha512-[A-Za-z0-9+/]{86}==)(?![A-Za-z0-9+/=])'
const maskChecksums = (text) =>
  text.replace(new RegExp(CHECKSUM_SOURCE, 'g'), (hash) => ' '.repeat(hash.length))

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Applies the rewrite rules to one file's text: `pattern` rules, then `text`
 * rules longest first (so an email is swapped whole before its name part
 * is), then `word` rules.
 */
export const applyRewrites = (text, rules) =>
  text
    .split(new RegExp(`(${CHECKSUM_SOURCE})`))
    .map((segment, i) => (i % 2 === 1 ? segment : rewriteSegment(segment, rules)))
    .join('')

const rewriteSegment = (text, rules) => {
  let out = text
  for (const rule of rules.filter((r) => r.pattern !== undefined)) {
    out = out.replace(new RegExp(rule.pattern, 'g'), rule.to)
  }
  const literal = rules
    .filter((rule) => rule.text !== undefined)
    .sort((a, b) => b.text.length - a.text.length)
  for (const rule of literal) {
    out = out.replace(new RegExp(escapeRegExp(rule.text), 'gi'), rule.to)
  }
  const words = new Map(
    rules.filter((rule) => rule.word !== undefined).map((rule) => [rule.word.toLowerCase(), rule.to]),
  )
  if (words.size === 0) return out
  return out.replace(LETTER_RUNS, (run) =>
    splitWords(run)
      .map((part) => {
        const lower = part.toLowerCase()
        const to = words.get(lower)
        if (to !== undefined) return sameCase(part, to)
        const plural = lower.endsWith('s') ? words.get(lower.slice(0, -1)) : undefined
        return plural === undefined ? part : sameCase(part.slice(0, -1), plural) + part.slice(-1)
      })
      .join(''),
  )
}

const base64Variants = (term) => {
  // The base64 of a term depends on where it starts within a 3-byte group,
  // so encode it at all three offsets and keep only the characters that do
  // not depend on its neighbours.
  const bytes = Buffer.from(term, 'utf8')
  const variants = []
  for (let offset = 0; offset < 3; offset++) {
    const padded = Buffer.concat([Buffer.alloc(offset), bytes])
    const encoded = padded.toString('base64').replace(/=+$/, '')
    const start = Math.ceil((offset * 4) / 3)
    const end = Math.floor(((offset + bytes.length) * 4) / 3)
    if (end - start >= 4) variants.push(encoded.slice(start, end))
  }
  return variants
}

const caseForms = (term) => [
  ...new Set([term, term.toLowerCase(), term.toUpperCase(), term[0].toUpperCase() + term.slice(1).toLowerCase()]),
]

// Shorter terms make base64 patterns of three or four characters, which turn
// up by chance in lockfile hashes.
const BASE64_MIN_LENGTH = 6

// A hard wrap parts a name of several words, and a quote, list or comment mark
// can start the next line.
const wrappedPattern = (needle) => {
  const words = needle.split(/\s+/).filter(Boolean)
  if (words.length < 2) return null
  return new RegExp(words.map(escapeRegExp).join('(?:[^\\S\\n]+|\\s*\\n[\\s>*#/;-]*)'), 'i')
}

/**
 * Compiles denylist entries once for many files. An entry's `label` is what a
 * hit is called, for a caller that may not print the entry itself.
 */
export const compileDenylist = (entries) =>
  entries.map((entry, index) => {
    if (entry.text !== undefined) {
      const needle = normalizeForScan(entry.text).toLowerCase()
      const b64 =
        entry.text.length >= BASE64_MIN_LENGTH
          ? caseForms(entry.text).flatMap(base64Variants)
          : []
      return { index, kind: 'text', label: entry.label ?? entry.text, needle, b64, wrapped: wrappedPattern(needle) }
    }
    return { index, kind: 'word', label: entry.label ?? entry.word, word: entry.word.toLowerCase() }
  })

const lineOf = (text, offset) => text.slice(0, offset).split('\n').length

const wordHit = (text, word) => {
  for (const match of text.matchAll(LETTER_RUNS)) {
    let at = match.index
    for (const part of splitWords(match[0])) {
      const lower = part.toLowerCase()
      if (lower === word || lower === `${word}s`) return at
      at += part.length
    }
  }
  return -1
}

/**
 * Every denylist hit in one text, as { entry, line, how }. `line` is in the
 * normalized text, which keeps the original's line breaks.
 */
export const scanText = (text, compiled) => {
  const hits = []
  const raw = maskChecksums(text)
  const normalized = normalizeForScan(raw)
  const decoded = normalizeForScan(decodeEscapes(normalized))
  // Both, because in C:\whole%20name the escape's letter is the name's own.
  const views = [
    ['plain', normalized],
    ['escaped', decoded],
    ['escaped', blankEscapes(decoded)],
  ]
  for (const entry of compiled) {
    let found = null
    for (const [how, view] of views) {
      const at =
        entry.kind === 'text' ? view.toLowerCase().indexOf(entry.needle) : wordHit(view, entry.word)
      if (at >= 0) {
        found = { how, line: lineOf(view, at) }
        break
      }
    }
    if (!found && entry.wrapped) {
      const at = normalized.search(entry.wrapped)
      if (at >= 0) found = { how: 'wrapped', line: lineOf(normalized, at) }
    }
    if (!found && entry.kind === 'text') {
      for (const pattern of entry.b64) {
        const at = raw.indexOf(pattern)
        if (at >= 0) {
          found = { how: 'base64', line: lineOf(raw, at) }
          break
        }
      }
    }
    if (found) hits.push({ entry: entry.label, kind: entry.kind, ...found })
  }
  return hits
}
