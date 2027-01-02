// What makes a second seed run safe: a record of every item each seed folder
// has already delivered, kept in the database beside the items themselves.
//
// "Create what is missing by name" is not enough on its own. An item the
// household deleted or renamed is missing by name too, and would come back on
// the next `docker compose up`. So a run creates an item only when its folder
// never delivered it before, and touches nothing that already exists.
//
// The record is one JSON value per folder in Payload's own key-value table
// (payload.kv), which is in the schema since the first migration. It is per
// folder because a household that clears out the demo and then brings its own
// workbooks wants its own "Tacos", even though it deleted the demo's.
import type { CollectionSlug, Payload } from 'payload'

// Collections, plus the two edits a seed makes on a document that exists.
type Kind = CollectionSlug | 'macro-targets' | 'gating-flag'
type Stored = Record<string, [key: string, id: number][]>

const STORE_PREFIX = 'seed-import:'

export type SeedRun = {
  payload: Payload
  // SEED_OVERWRITE: put every item back to the file's values, and create again
  // the ones the household deleted or renamed.
  overwrite: boolean
  has: (kind: Kind, key: string) => boolean
  idOf: (kind: Kind, key: string) => number | undefined
  remember: (kind: Kind, key: string, id: number) => void
  save: () => Promise<void>
}

export const startSeedRun = async (
  payload: Payload,
  source: string,
  overwrite: boolean,
): Promise<SeedRun> => {
  const storeKey = `${STORE_PREFIX}${source}`
  const stored = (await payload.kv.get<Stored>(storeKey)) ?? {}
  const delivered = new Map(
    Object.entries(stored).map(([kind, entries]) => [kind, new Map(entries)]),
  )
  return {
    payload,
    overwrite,
    has: (kind, key) => delivered.get(kind)?.has(key) ?? false,
    idOf: (kind, key) => delivered.get(kind)?.get(key),
    remember: (kind, key, id) => {
      delivered.set(kind, (delivered.get(kind) ?? new Map()).set(key, id))
    },
    save: () =>
      payload.kv.set(
        storeKey,
        Object.fromEntries([...delivered].map(([kind, entries]) => [kind, [...entries]])),
      ),
  }
}

/** Whether an earlier run delivered anything of this kind, from any folder. */
export const everRecorded = async (payload: Payload, kind: Kind): Promise<boolean> => {
  for (const key of await payload.kv.keys()) {
    if (!key.startsWith(STORE_PREFIX)) continue
    if ((await payload.kv.get<Stored>(key))?.[kind]?.length) return true
  }
  return false
}

/**
 * Waits for any other seed on this database to finish, then runs this one. Two
 * at once would create the same items twice, and the last to finish would save
 * its record over the other's. Start the run inside it: startSeedRun reads the
 * record.
 */
export const oneSeedAtATime = async <T>(
  payload: Payload,
  seed: () => Promise<T>,
): Promise<T> => {
  const connection = await payload.db.pool.connect()
  try {
    await connection.query(`select pg_advisory_lock(hashtext('wellness seeds'))`)
    return await seed()
  } finally {
    // Closing the connection, not returning it to the pool, drops the lock.
    connection.release(true)
  }
}

type ItemRules = {
  find: (key: string) => Promise<number | undefined>
  create: (key: string) => Promise<number>
  // Puts the file's values back. Returns whether anything differed.
  overwrite?: (key: string, id: number) => Promise<boolean>
}

/** The items of one collection that a seed file lists, by their key in the file. */
export class SeedItems {
  private readonly ids = new Map<string, number>()
  private readonly counts = { created: 0, overwritten: 0, kept: 0 }
  private readonly gone = new Set<string>()

  constructor(
    private readonly run: SeedRun,
    private readonly collection: CollectionSlug,
    private readonly rules: ItemRules,
  ) {}

  async import(key: string): Promise<void> {
    const { run, collection, rules } = this
    const found = await rules.find(key)
    if (found !== undefined) {
      const changed = run.overwrite && ((await rules.overwrite?.(key, found)) ?? false)
      this.counts[changed ? 'overwritten' : 'kept']++
      this.settle(key, found)
      return
    }
    if (run.overwrite || !run.has(collection, key)) {
      await this.create(key)
      return
    }
    const id = run.idOf(collection, key)!
    if (await this.exists(id)) {
      this.counts.kept++
      this.settle(key, id)
    } else {
      this.gone.add(key)
    }
  }

  /**
   * The item's id, for something new that refers to it. An item the household
   * deleted is created again here: a new day template that silently lost a
   * food would add up to a wrong total.
   */
  async need(key: string): Promise<number> {
    return this.ids.get(key) ?? this.create(key)
  }

  id(key: string): number | undefined {
    return this.ids.get(key)
  }

  summary(label: string): string[] {
    const { created, overwritten, kept } = this.counts
    return [
      `${label}: ${created} created, ${overwritten} overwritten, ${kept} left as they are`,
      ...(this.gone.size > 0
        ? [`  deleted in the app, not brought back: ${[...this.gone].join(', ')}`]
        : []),
    ]
  }

  private async create(key: string): Promise<number> {
    const id = await this.rules.create(key)
    this.counts.created++
    this.gone.delete(key)
    this.settle(key, id)
    return id
  }

  private settle(key: string, id: number): void {
    this.ids.set(key, id)
    this.run.remember(this.collection, key, id)
  }

  private async exists(id: number): Promise<boolean> {
    const { totalDocs } = await this.run.payload.count({
      collection: this.collection,
      where: { id: { equals: id } },
    })
    return totalDocs > 0
  }
}
