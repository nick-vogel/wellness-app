import { sql } from '@payloadcms/db-postgres'
import { APIError, type PayloadRequest } from 'payload'

type LockedTable =
  | 'check_offs'
  | 'dinners'
  | 'exercise_categories'
  | 'foods'
  | 'member_days'
  | 'weight_readings'

/** The request's own transaction. Throws when it has none, so a caller never writes outside one. */
export const transactionDb = async (req: PayloadRequest, caller: string) => {
  const db = (
    req.payload.db as unknown as {
      sessions?: Record<
        string,
        { db: { execute: (q: unknown) => Promise<{ rows: unknown[] }> } }
      >
    }
  ).sessions?.[String(await req.transactionID)]?.db
  if (!db) {
    throw new Error(`${caller}: no transaction session`)
  }
  return db
}

/**
 * Holds a row until the request's transaction ends. Throws when the request has
 * no transaction, because the lock would release at once. A share lock waits
 * for a write to the row, and lets other share locks in. `no key update` holds
 * back every write, and lets a foreign key check through (see `lockMembers`).
 * Answers whether the row is still there: a delete it waited for may have taken
 * it.
 */
export const lockRow = async (
  req: PayloadRequest,
  table: LockedTable,
  id: number | string,
  mode: 'share' | 'no key update' | 'update' = 'update',
): Promise<boolean> => {
  const db = await transactionDb(req, `${table} lock`)
  const { rows } = await db.execute(
    sql`select id from ${sql.identifier(table)} where id = ${id} for ${sql.raw(mode)}`,
  )
  return rows.length > 0
}

/**
 * For a delete guard, before it looks for uses: a use being saved right now is
 * then visible to it. Without the lock Postgres refuses such a delete with a
 * server error, or silently empties the reference. The second of two deletes
 * fails with a server error too.
 */
export const lockForDelete = async (
  req: PayloadRequest,
  table: LockedTable,
  id: number | string,
  name: string,
): Promise<void> => {
  if (!(await lockRow(req, table, id))) {
    throw new APIError(`This ${name} has already been deleted.`, 404)
  }
}

/**
 * Holds a member's row against every other write to it, or every member's row
 * when no id is given, in id order so that two callers cannot deadlock.
 *
 * `no key update`, not `update`: Payload 3.97.0 deletes the member's open-edit
 * document after this. Someone taking that edit over holds the document and
 * then needs the member's row for its foreign key, which `update` refuses.
 */
export const lockMembers = async (req: PayloadRequest, id?: number | string): Promise<void> => {
  const db = await transactionDb(req, 'users lock')
  const which = id === undefined ? sql`` : sql`where id = ${id}`
  await db.execute(sql`select id from users ${which} order by id for no key update`)
}
