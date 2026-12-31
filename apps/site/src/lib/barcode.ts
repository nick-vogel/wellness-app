// The barcode decoder (v2 AC 18, AC 20).
//
// zxing-wasm, NOT BarcodeDetector: Safari/iOS does not implement the Barcode
// Detection API, and because every iOS browser is WebKit underneath there is no
// iOS browser where it works. The members are on iPhones.
//
// THE THING THIS FILE EXISTS TO GET RIGHT: zxing-wasm fetches its .wasm binary
// from the jsDelivr CDN BY DEFAULT. Left alone, a scan would silently depend at
// runtime on a third-party CDN that appears nowhere in this project's
// infrastructure, and that nobody would think to check when scanning mysteriously
// stopped working. The `?url` import below makes Vite emit the binary as a normal
// same-origin asset, and prepareZXingModule points the loader at it.
//
// Everything here is imported LAZILY by the scan sheet, so the daily view never
// pays for the decoder in its bundle.

import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url'
import { prepareZXingModule, readBarcodes } from 'zxing-wasm/reader'

let prepared = false

const prepare = () => {
  if (prepared) return
  prepareZXingModule({
    overrides: {
      // Same-origin, versioned by Vite's asset hash, cached after first use.
      // Never cdn.jsdelivr.net.
      locateFile: wasmLocation,
    },
  })
  prepared = true
}

// Resolve zxing's wasm to OUR asset, never the library's jsDelivr default.
const wasmLocation = (path: string, prefix: string): string =>
  path.endsWith('.wasm') ? wasmUrl : `${prefix}${path}`

/**
 * Decode one frame. Returns the first barcode found, or null.
 *
 * Retail barcodes only: a nutrition label carries an EAN/UPC, and narrowing the
 * formats keeps each decode cheap, which matters on a phone.
 */
export const decodeFrame = async (image: ImageData): Promise<string | null> => {
  // An e2e seam, and a deliberate one. A real camera pointed at a real barcode
  // cannot be driven in CI: it would mean shipping a barcode video fixture and
  // hoping a WASM decode lands reliably in a headless browser, which tests the
  // LIBRARY rather than our four outcomes. So the e2e injects a decode result and
  // exercises the flow; the real decode is proven by a human scanning a real
  // packet (the phase 5 acceptance pass).
  //
  // DEV-ONLY. It is compiled out of the production bundle: a page-level global of
  // this name would otherwise disable the decoder outright, and decodeFrame would
  // return null forever with no signal at all.
  if (import.meta.env.DEV) {
    const injected = (globalThis as { __wellnessDecode__?: string | null }).__wellnessDecode__
    if (injected !== undefined) return injected
  }

  prepare()
  const results = await readBarcodes(image, {
    formats: ['EAN-13', 'EAN-8', 'UPC-A', 'UPC-E'],
    tryHarder: true,
  })
  const hit = results.find((r) => r.isValid && r.text)
  return hit?.text ?? null
}
