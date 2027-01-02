import { useCallback, useEffect, useRef, useState } from 'react'

import type { ScanPrefill } from '@wellness/open-food-facts'

import {
  lookUpBarcode,
  type FoodOption,
  type PreviousCheck,
  type ScanLookup,
  type ScanReason,
} from '@/lib/scan'

// The scan sheet (v2 AC 17, 18, 19, 20).
//
// Four outcomes. On the daily view every one of them lands on the SAME
// confirm-and-correct form, unless the barcode already has a food, so there is
// exactly one save path and no branch can dead-end:
//   1. barcode hit        -> the form, prefilled
//   2. barcode miss       -> the form, empty (the barcode is kept, not lost)
//   3. undecodable        -> the member gives up; the form, empty
//   4. camera denied/none -> the form, empty, with a plain explanation
//
// AC 20: the image NEVER leaves the phone. Frames are decoded on-device, and the
// only thing that goes out is a barcode string, to our cms (ADR 0001).

export type ScanOutcome = {
  prefill: ScanPrefill | null
  barcode: string | null
  /**
   * Why we landed here with nothing. Null on a hit.
   *
   * `miss` and `rate-limited` are not the same answer and must never be shown as
   * each other: a miss means Open Food Facts has no data for this packet, and a
   * rate limit means we never asked.
   */
  reason: ScanReason | null
  /** The food that already carries this barcode. */
  existingFoodId: number | null
  /** That food's row, when the page that scanned has it. */
  existingFood?: FoodOption
  /** The earlier check of this packet, so the screen can name it. */
  previous: PreviousCheck | null
}

/** Everything but the prefill, for the four outcomes that have no lookup. */
const NO_LOOKUP = { prefill: null, existingFoodId: null, previous: null } as const

type Phase = 'starting' | 'scanning' | 'looking-up' | 'denied' | 'no-camera'

export function ScanSheet({
  ask = lookUpBarcode,
  onDone,
  onClose,
}: {
  ask?: (barcode: string) => Promise<ScanLookup>
  onDone: (outcome: ScanOutcome) => void
  onClose: () => void
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const frameRef = useRef<number | null>(null)
  const doneRef = useRef(false)
  // Which camera session is current. getUserMedia is ASYNC and cannot be
  // cancelled, so a hidden/visible flap (a notification banner, Control Center, an
  // incoming call - all routine on iOS, where gUM takes 100-500ms) can leave two
  // acquisitions in flight. Without this, BOTH resolve: the first stream is
  // overwritten in the ref and its tracks are never stopped, so the camera light
  // stays on with nothing showing it, and two decode loops run at once. A stale
  // session checks this counter after every await and shuts itself down.
  const genRef = useRef(0)
  // A lookup is running, so the camera has done its job. Restarting it would read
  // the same packet again and record a second scan.
  const lookingUpRef = useRef(false)
  // The parent passes a new `ask` and `onDone` on every render. Held in refs so a
  // render never reaches the camera effect below, which would restart the camera,
  // and so a late answer goes to the current `onDone`.
  const askRef = useRef(ask)
  const onDoneRef = useRef(onDone)
  useEffect(() => {
    askRef.current = ask
    onDoneRef.current = onDone
  }, [ask, onDone])

  const [phase, setPhase] = useState<Phase>('starting')

  // Stop EVERYTHING. Called on close, on unmount, and when the tab is hidden.
  // A camera light that stays on after you have left the screen is a trust
  // problem, not a cosmetic one - and on iOS, backgrounding Safari mid-scan (a
  // call, a notification) is a real path where no unmount ever fires.
  const stop = useCallback(() => {
    // Invalidate any session still in flight, so a gUM that resolves after this
    // stops itself instead of installing a stream nobody will ever turn off.
    genRef.current += 1
    if (frameRef.current !== null) {
      clearTimeout(frameRef.current)
      frameRef.current = null
    }
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    // Release the stream from the element too. Stopping the tracks is what turns
    // the camera light off, but a <video> still holding a dead srcObject is a
    // reference nobody wants.
    if (videoRef.current) videoRef.current.srcObject = null
  }, [])

  const finish = useCallback(
    (outcome: ScanOutcome) => {
      if (doneRef.current) return
      doneRef.current = true
      stop()
      onDoneRef.current(outcome)
    },
    [stop],
  )

  const lookUp = useCallback(
    async (barcode: string) => {
      lookingUpRef.current = true
      setPhase('looking-up')
      const result = await askRef.current(barcode)
      if (!result.ok) {
        // We never got an answer, so this is NOT a miss and must not be worded
        // as one. The barcode is still kept, so nothing is lost.
        finish({ ...NO_LOOKUP, barcode, reason: result.reason })
        return
      }
      finish({
        // A miss is not a failure: it lands on the same form, empty, with the
        // barcode kept so the member does not lose it.
        prefill: result.prefill,
        barcode,
        reason: result.reason,
        existingFoodId: result.existingFoodId,
        existingFood: result.existingFood,
        previous: result.previous,
      })
    },
    [finish],
  )

  useEffect(() => {
    // Set again here because the cleanup below ends the scan, and StrictMode runs
    // that cleanup once before the real mount.
    doneRef.current = false
    let cancelled = false
    const canvas = document.createElement('canvas')

    // Decode ~8 times a second, on a DOWNSCALED frame, not every animation frame
    // at full sensor resolution. A WASM decode of a 1080p frame 60 times a second
    // pins the CPU, heats the phone, and drains the battery to no purpose: a
    // barcode does not move that fast, and 640px is plenty of detail to read one.
    const DECODE_INTERVAL_MS = 125
    const MAX_WIDTH = 640

    const tick = async (gen: number) => {
      // A tick from a SUPERSEDED session must not keep scheduling itself, and must
      // not act on the frame it was awaiting.
      if (cancelled || gen !== genRef.current) return
      const video = videoRef.current

      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        const scale = Math.min(1, MAX_WIDTH / video.videoWidth)
        canvas.width = Math.round(video.videoWidth * scale)
        canvas.height = Math.round(video.videoHeight * scale)

        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        // No 2d context is a dead end for decoding, but it must NOT silently kill
        // the loop: the member would sit on a live camera that never scans and
        // never explains itself. Fall through and try again.
        if (ctx) {
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
          const image = ctx.getImageData(0, 0, canvas.width, canvas.height)

          try {
            // Lazy: the decoder (and its wasm) load only once someone actually
            // scans, so the daily view's bundle never carries them.
            const { decodeFrame } = await import('@/lib/barcode')
            const barcode = await decodeFrame(image)
            if (cancelled || gen !== genRef.current) return
            if (barcode) {
              void lookUp(barcode)
              return
            }
          } catch {
            // A single bad frame is not an error. Keep looking.
          }
        }
      }

      if (!cancelled && gen === genRef.current) {
        frameRef.current = window.setTimeout(() => void tick(gen), DECODE_INTERVAL_MS)
      }
    }

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setPhase('no-camera')
        return
      }
      // Re-entrant BY CONSTRUCTION, not by hope: stop() invalidates every session
      // still in flight, and this one claims the next generation. If another start
      // overtakes us while we await, our stream is stopped rather than installed.
      stop()
      const gen = genRef.current
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
        })
        // getUserMedia cannot be cancelled, so THIS is where a superseded session
        // gives its camera back. Without it the light stays on and nothing on
        // screen is using it.
        if (cancelled || gen !== genRef.current) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
          await videoRef.current.play().catch(() => {})
        }
        if (cancelled || gen !== genRef.current) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        setPhase('scanning')
        frameRef.current = window.setTimeout(() => void tick(gen), 0)
      } catch (e) {
        // The one await path that also needs the generation guard. Browsers reject
        // getUserMedia while the document is HIDDEN - exactly the flap this counter
        // exists to survive - so a stale rejection arriving after a newer session is
        // already scanning would flip a live camera to "No camera access", with the
        // decoder still running behind it.
        if (cancelled || gen !== genRef.current) return

        // A denied permission is an ORDINARY outcome, not a crash. It gets an
        // explanation and a way forward, never an error screen or a nag loop.
        const name = (e as { name?: string }).name
        setPhase(name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no-camera' : 'denied')
      }
    }

    void start()

    // SYMMETRIC. Stopping on hidden without restarting on visible is not a
    // lifecycle, it is a dead screen: a call or a notification pulls the member
    // out of Safari, they come back, and the video is a frozen last frame while
    // the hint still cheerfully reads "Point the camera at the barcode." Nothing
    // would ever decode again, and nothing would say why.
    const onVisibility = () => {
      if (cancelled || doneRef.current) return
      if (document.visibilityState === 'hidden') {
        stop()
      } else if (!lookingUpRef.current) {
        void start()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      cancelled = true
      // Leaving the page is a cancel too: a lookup still running opens nothing.
      doneRef.current = true
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
    }
  }, [lookUp, stop])

  const bail = (reason: ScanOutcome['reason']) => finish({ ...NO_LOOKUP, barcode: null, reason })

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Scan a barcode"
      className="fixed inset-0 z-50 flex flex-col bg-black"
      data-testid="scan-sheet"
    >
      <div className="relative flex-1 overflow-hidden">
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className="h-full w-full object-cover"
          data-testid="scan-video"
        />
        {phase === 'scanning' ? (
          <div className="pointer-events-none absolute inset-x-8 top-1/2 h-32 -translate-y-1/2 rounded-lg border-2 border-white/80" />
        ) : null}
      </div>

      <div className="bg-white p-4">
        {phase === 'starting' ? (
          <p className="text-sm text-neutral-600">Starting the camera...</p>
        ) : null}

        {phase === 'scanning' ? (
          <p className="text-sm text-neutral-600" data-testid="scan-hint">
            Point the camera at the barcode.
          </p>
        ) : null}

        {phase === 'looking-up' ? (
          <p className="text-sm text-neutral-600" data-testid="scan-lookup">
            Looking it up...
          </p>
        ) : null}

        {phase === 'denied' ? (
          <div data-testid="scan-denied">
            <p className="font-medium">No camera access</p>
            <p className="mt-1 text-sm text-neutral-600">
              The camera permission is turned off for this site, so there is nothing to scan with. You
              can still add the food by typing it in.
            </p>
          </div>
        ) : null}

        {phase === 'no-camera' ? (
          <div data-testid="scan-no-camera">
            <p className="font-medium">No camera on this device</p>
            <p className="mt-1 text-sm text-neutral-600">You can still add the food by typing it in.</p>
          </div>
        ) : null}

        <div className="mt-4 flex gap-2">
          {/* Always available, in EVERY phase. A scan that will not decode must
              never trap the member on this screen. */}
          <button
            type="button"
            onClick={() =>
              bail(phase === 'denied' ? 'denied' : phase === 'no-camera' ? 'no-camera' : 'manual')
            }
            data-testid="scan-manual"
            className="min-h-[44px] flex-1 rounded-lg bg-indigo-600 px-4 text-base font-medium text-white"
          >
            Enter it manually
          </button>
          <button
            type="button"
            onClick={() => {
              // A lookup may still be running, and its answer must open nothing.
              doneRef.current = true
              stop()
              onClose()
            }}
            className="min-h-[44px] rounded-lg border border-neutral-300 bg-white px-4 text-base"
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
