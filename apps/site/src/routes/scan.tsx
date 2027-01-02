import { useCallback, useEffect, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import type { Scan, User } from '@wellness/types'
import { recordedScan } from '@wellness/scan-record'

import { AllergenNote } from '@/components/allergens'
import { ErrorLine } from '@/components/ErrorLine'
import { NavButton } from '@/components/NavButton'
import { MACROS, NewFoodForm } from '@/components/NewFoodForm'
import { ScanSheet, type ScanOutcome } from '@/components/ScanSheet'
import { api } from '@/lib/api'
import { humanTimestamp } from '@/lib/dates'
import { foodsByBarcode, SCAN_REASON_FACT, type ScanReason } from '@/lib/scan'

// The scan screen (#31).
//
// It is for checking a packet in a shop. "Add an item" on the daily view scans
// too, but that is the log-what-I-am-eating flow and ends in logging the food or
// in a form that creates one, which is wrong for something nobody might buy.
//
// SO A SCAN WRITES NOTHING TO `foods`. A history entry can still be turned into
// one, deliberately, by one tap (#32), and that is the ONLY path by which the
// scanner ever writes to `foods`. It goes through the SAME confirm-and-correct
// form the daily view's "Add an item" scan uses, so there is one save path and
// the member fixes a wrong value before it is saved. The member stays here
// afterwards: someone standing in a shop is not eating the packet yet, and
// sending them to the daily view would drop them into the flow this screen
// exists to avoid.
//
// The HISTORY is the part that makes it worth opening twice. It answers "have we
// checked this box before, and what did it say", which is the question you have
// the second time you pick up the same packet. Both members see all of it: the
// pantry is shared, and a per-member history answers the question half the time.
//
// The page shows the history FIRST and opens the camera only when the member
// asks for it, so the camera permission is not demanded by arriving here.

/** What the list asks for: not the source record, and only the name of the member. */
type HistoryEntry = Omit<Scan, 'member' | 'raw' | 'evidence'> & {
  member: number | Pick<User, 'id' | 'name'>
}

const memberName = (member: HistoryEntry['member']): string =>
  typeof member === 'object' ? member.name : 'Someone'

/** The heading for every outcome that is not a hit. */
const HEADING: Record<ScanReason, (barcode: string | null) => string> = {
  miss: (barcode) => `Not in the database (${barcode})`,
  'rate-limited': () => 'No answer',
  error: () => 'No answer',
  denied: () => 'No camera access',
  'no-camera': () => 'No camera on this device',
  manual: () => 'Nothing scanned',
}

/** A product's heading. Open Food Facts has products that nobody has named. */
const productHeading = (name: string | null | undefined, barcode: string | null): string =>
  name || `Product with no name (${barcode})`

export const Route = createFileRoute('/scan')({
  component: ScanView,
})

function ScanView() {
  const { me } = Route.useRouteContext()
  const [history, setHistory] = useState<HistoryEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null)
  // The barcodes that already have a food. An entry in here carries no add
  // action: the barcode is unique on `foods`, so a second one is a duplicate.
  //
  // NULL MEANS UNRESOLVED, and that distinction is load bearing. An empty set
  // says "checked, and none of these are foods"; null says "the check has not
  // answered". Collapsing the two would make a failed check show the add action
  // on EVERY entry, including the ones that already have a food, which is the
  // exact duplicate the unique barcode index exists to prevent.
  const [known, setKnown] = useState<Set<string> | null>(null)
  // The history entry being turned into a food, as the confirm form takes it.
  const [adding, setAdding] = useState<ScanOutcome | null>(null)

  const load = useCallback(async () => {
    setError(null)
    let docs: HistoryEntry[]

    try {
      // Newest first, so the thing just checked is at the top.
      //
      // `populate` narrows the joined user to its NAME. `Users.read` is a bare
      // "is there a session" rule with no field restrictions, so a plain depth=1
      // would ship both members' session tokens and passkey public keys to the
      // browser to render one word.
      //
      // `raw` and `evidence` are the source record, most of each row's size, and
      // the page reads neither. `pagination=false` keeps the limit and leaves out
      // the count of all scans.
      const res = await api(
        '/scans?limit=100&depth=1&sort=-createdAt&populate[users][name]=true' +
          '&select[raw]=false&select[evidence]=false&pagination=false',
      )
      if (!res.ok) throw new Error('could not load the scan history')
      const data = (await res.json()) as { docs: HistoryEntry[] }
      docs = data.docs
      setHistory(docs)
    } catch (e) {
      setError((e as Error).message)
      return
    }

    // A SEPARATE try, and the history is already on screen. The history is the
    // part worth reading in a shop, so a `foods` outage must not hide it. What
    // the outage does cost is the add action, which stays hidden until the
    // check answers.
    try {
      setKnown(await foodsByBarcode(docs.map((entry) => entry.barcode)))
    } catch (e) {
      setKnown(null)
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // The endpoint wrote the row before it answered, so the history is refetched
  // rather than patched: one source of truth for what was recorded.
  const done = (result: ScanOutcome) => {
    setScanning(false)
    setOutcome(result)
    void load()
  }

  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 p-4">
      <header className="flex items-center justify-between">
        <h1 className="text-xl font-bold text-indigo-900">Scan</h1>
        <nav className="flex items-center gap-3">
          {me ? <span className="text-sm text-neutral-600">{me.name}</span> : null}
          <NavButton to="/">Today</NavButton>
        </nav>
      </header>

      <p className="text-sm text-neutral-600">
        Check what is in a packet. Nothing here is added to your foods.
      </p>

      <button
        type="button"
        onClick={() => {
          setOutcome(null)
          setScanning(true)
        }}
        data-testid="scan-open"
        className="min-h-[44px] rounded-lg bg-indigo-600 px-4 text-base font-medium text-white"
      >
        Scan a packet
      </button>

      {error ? <ErrorLine message={error} /> : null}

      {outcome ? <Result outcome={outcome} /> : null}

      <section>
        <h2 className="text-base font-semibold text-neutral-800">Checked before</h2>
        {history === null ? (
          <p className="mt-2 text-sm text-neutral-600">Loading...</p>
        ) : history.length === 0 ? (
          <p className="mt-2 text-sm text-neutral-600" data-testid="scan-history-empty">
            Nothing has been checked yet. Scan a packet and it shows up here.
          </p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2" data-testid="scan-history">
            {history.map((entry) => (
              <Entry
                key={entry.id}
                entry={entry}
                isFood={known === null ? null : known.has(entry.barcode)}
                onAdd={setAdding}
              />
            ))}
          </ul>
        )}
      </section>

      {scanning ? <ScanSheet onDone={done} onClose={() => setScanning(false)} /> : null}

      {/* The member STAYS HERE after saving. The history is reloaded, so the
          entry they just added from then reads as already in their foods. */}
      {adding ? (
        <NewFoodForm
          outcome={adding}
          onSaved={() => {
            setAdding(null)
            void load()
          }}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </main>
  )
}

/**
 * One history entry, and the one place a scan may turn into a food.
 *
 * The reading shown is the one RECORDED AT SCAN TIME, which is what the member
 * acted on. It is never re-derived from the raw product and never refreshed.
 * `recordedScan` reads it back out of the row for both jobs at once: rendering
 * the note, and prefilling the form if the member decides to buy the packet.
 */
function Entry({
  entry,
  isFood,
  onAdd,
}: {
  entry: HistoryEntry
  /** Null while the duplicate check has not answered. Neither state is shown. */
  isFood: boolean | null
  onAdd: (outcome: ScanOutcome) => void
}) {
  const recorded = recordedScan(entry)

  return (
    <li
      className="rounded-lg border border-neutral-200 p-3"
      data-testid="scan-entry"
      data-barcode={entry.barcode}
    >
      <p className="font-medium" data-testid="scan-entry-name">
        {/* On a miss the barcode is the only thing identifying the row. That is
            correct: there is no product to name. */}
        {recorded.reason
          ? HEADING[recorded.reason](entry.barcode)
          : productHeading(entry.productName, entry.barcode)}
      </p>
      <p className="mt-1 text-sm text-neutral-600" data-testid="scan-entry-when">
        {humanTimestamp(entry.createdAt)}, checked by {memberName(entry.member)}
      </p>
      <AllergenNote readings={recorded.prefill?.allergens} />

      {isFood === null ? null : isFood ? (
        <p className="mt-2 text-sm text-neutral-600" data-testid="scan-entry-known">
          Already in your foods.
        </p>
      ) : (
        <button
          type="button"
          data-testid="scan-entry-add"
          onClick={() =>
            // A MISS gets the action too. The form already handles an empty
            // prefill, keeps the barcode, and says the database had no data, so
            // the member types the numbers off the packet exactly as they would
            // from the daily view. Withholding the action here would be a rule
            // the member has to learn for no gain.
            onAdd({ ...recorded, existingFoodId: null, previous: null })
          }
          className="mt-2 min-h-[44px] w-full rounded-lg border border-indigo-300 bg-indigo-50 px-3 text-sm font-medium text-indigo-800"
        >
          Add to my foods
        </button>
      )}
    </li>
  )
}

/** What the scan just said, above the history. */
function Result({ outcome }: { outcome: ScanOutcome }) {
  return (
    <section
      className="rounded-lg border border-indigo-200 bg-indigo-50 p-3"
      data-testid="scan-result"
    >
      <h2 className="font-semibold" data-testid="scan-result-name">
        {/* A HIT is named. Everything else is headed by what happened, and only a
            MISS may be headed "not in the database". A rate limited or failed
            lookup never asked, so heading it that way would be the exact claim
            the endpoint refuses to record. */}
        {outcome.prefill
          ? productHeading(outcome.prefill.name, outcome.barcode)
          : HEADING[outcome.reason ?? 'manual'](outcome.barcode)}
      </h2>

      {outcome.reason ? (
        <p
          className="mt-1 text-sm text-neutral-700"
          data-testid="scan-result-note"
          data-reason={outcome.reason}
        >
          {SCAN_REASON_FACT[outcome.reason](outcome.barcode)}
          {outcome.reason === 'miss' ? ' The check is recorded, so you will not repeat it.' : ''}
        </p>
      ) : null}

      <AllergenNote readings={outcome.prefill?.allergens} />

      {outcome.prefill ? (
        <>
          <p className="mt-2 text-sm text-neutral-700" data-testid="scan-result-serving">
            Per {outcome.prefill.gramsPerServing} g
            {outcome.prefill.servingFromLabel ? '' : ', because the packet gave no serving weight'}
          </p>
          {/* All five, not just calories. The member is deciding whether the
              product fits the day, and one number does not answer that. */}
          <ul className="mt-1 flex flex-wrap gap-x-3 text-sm text-neutral-700" data-testid="scan-result-macros">
            {MACROS.map(({ key, label }) => (
              <li key={key} data-testid={`scan-macro-${key}`}>
                {label} {outcome.prefill!.macros[key] ?? 'not known'}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {/* The answer to "have we checked this box before". */}
      {outcome.previous ? (
        <p className="mt-2 text-sm text-neutral-700" data-testid="scan-previous">
          Checked before on {humanTimestamp(outcome.previous.at)}, by{' '}
          {outcome.previous.member ?? 'someone'}.
        </p>
      ) : null}
    </section>
  )
}
