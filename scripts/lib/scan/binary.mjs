// Text the denylist can read inside the binary formats the export ships. A
// binary file in any other format fails the export as unreadable, because a
// scan that cannot see inside a file has not passed it.
import { inflateRawSync, inflateSync } from 'zlib'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const isUtf8 = (buffer) => {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    return true
  } catch {
    return false
  }
}

export const isBinary = (buffer) => buffer.includes(0) || !isUtf8(buffer)

/** Every piece of text in a PNG: tEXt, zTXt, iTXt and iCCP chunks, plus the raw bytes. */
export const pngTexts = (buffer) => {
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('not a PNG')
  const texts = [buffer.toString('latin1')]
  let at = 8
  while (at + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(at)
    const type = buffer.toString('latin1', at + 4, at + 8)
    const data = buffer.subarray(at + 8, at + 8 + length)
    if (data.length !== length) throw new Error('truncated PNG chunk')
    if (type === 'tEXt') texts.push(data.toString('latin1'))
    if (type === 'zTXt' || type === 'iCCP') {
      const nul = data.indexOf(0)
      if (nul < 0) throw new Error(`malformed ${type} chunk`)
      texts.push(data.toString('latin1', 0, nul), inflateSync(data.subarray(nul + 2)).toString('latin1'))
    }
    if (type === 'iTXt') {
      const nul = data.indexOf(0)
      const compressed = data[nul + 1] === 1
      let rest = nul + 3
      for (let i = 0; i < 2; i++) rest = data.indexOf(0, rest) + 1 // language tag, translated keyword
      const body = data.subarray(rest)
      texts.push(data.toString('utf8', 0, rest), (compressed ? inflateSync(body) : body).toString('utf8'))
    }
    if (type === 'IEND') break
    at += 12 + length
  }
  return texts
}

/** Every entry of a zip (an .xlsx is one), inflated, with its name. */
export const zipEntries = (buffer) => {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0) throw new Error('not a zip: no end of central directory')
  const count = buffer.readUInt16LE(eocd + 10)
  let at = buffer.readUInt32LE(eocd + 16)
  const entries = []
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip central directory')
    const method = buffer.readUInt16LE(at + 10)
    const compressedSize = buffer.readUInt32LE(at + 20)
    const nameLength = buffer.readUInt16LE(at + 28)
    const extraLength = buffer.readUInt16LE(at + 30)
    const commentLength = buffer.readUInt16LE(at + 32)
    const localOffset = buffer.readUInt32LE(at + 42)
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength)
    const comment = buffer.toString('utf8', at + 46 + nameLength + extraLength, at + 46 + nameLength + extraLength + commentLength)
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const start = localOffset + 30 + localNameLength + localExtraLength
    const raw = buffer.subarray(start, start + compressedSize)
    let data
    if (method === 0) data = raw
    else if (method === 8) data = inflateRawSync(raw)
    else throw new Error(`zip entry ${name} uses compression method ${method}`)
    entries.push({ name, comment, data })
    at += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

const zipArchiveComment = (buffer) => {
  const eocd = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0) throw new Error('not a zip: no end of central directory')
  const end = eocd + 22 + buffer.readUInt16LE(eocd + 20)
  if (end > buffer.length) throw new Error('truncated zip archive comment')
  return buffer.toString('utf8', eocd + 22, end)
}

// Styled text in an .xlsx is split into runs, one <t> per style change, so a
// word can sit in no single run. Each group's runs are joined back up,
// leaving out phonetic guides (rPh), which repeat a reading after the text.
const PHONETIC = /<((?:\w+:)?rPh)\b(?:[^>]*[^/>])?>[\s\S]*?<\/\1>/g
const RUN = /<(?:\w+:)?t\b(?:[^>]*[^/>])?>([\s\S]*?)<\/(?:\w+:)?t>/g
const xmlRunTexts = (xml) =>
  [...xml.matchAll(/<((?:\w+:)?(?:si|is|text|p))\b[^>]*>([\s\S]*?)<\/\1>/g)].map((group) =>
    [...group[2].replace(PHONETIC, '').matchAll(RUN)].map((run) => run[1]).join(''),
  )

/** The texts the denylist reads for one binary file, by extension. */
export const binaryTexts = (path, buffer) => {
  const ext = path.toLowerCase().split('.').pop()
  if (ext === 'png') return pngTexts(buffer)
  if (ext === 'xlsx') {
    const texts = zipEntries(buffer).flatMap((entry) => {
      if (!isBinary(entry.data)) {
        const xml = entry.data.toString('utf8')
        return [entry.name, entry.comment, xml, ...xmlRunTexts(xml)]
      }
      const nested = binaryTexts(entry.name, entry.data)
      if (nested === null) throw new Error(`holds ${entry.name}, a binary in a format the scan cannot read`)
      return [entry.name, entry.comment, ...nested]
    })
    return [...texts, zipArchiveComment(buffer)]
  }
  if (ext === 'ico') {
    // An icon holds PNG or bitmap images. Read the PNGs like any PNG, and the
    // whole file as bytes for the bitmaps.
    const texts = [buffer.toString('latin1')]
    const count = buffer.readUInt16LE(4)
    for (let i = 0; i < count; i++) {
      const size = buffer.readUInt32LE(6 + i * 16 + 8)
      const offset = buffer.readUInt32LE(6 + i * 16 + 12)
      const image = buffer.subarray(offset, offset + size)
      if (image.subarray(0, 8).equals(PNG_SIGNATURE)) texts.push(...pngTexts(image))
    }
    return texts
  }
  return null
}
