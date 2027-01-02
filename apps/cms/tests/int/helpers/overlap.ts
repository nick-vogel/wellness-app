import type { Payload } from 'payload'

const waitingOnALock = async (payload: Payload) => {
  const { rows } = await (
    payload.db as unknown as { pool: { query: (q: string) => Promise<{ rows: unknown[] }> } }
  ).pool.query(
    `select 1 from pg_stat_activity
     where datname = current_database() and wait_event_type = 'Lock'`,
  )
  return rows.length > 0
}

/** Waits until the request has finished (true), or is waiting for a row another one holds. */
export const doneOrQueued = async (payload: Payload, request: Promise<unknown>): Promise<boolean> => {
  let done = false
  const settled = request.then(
    () => (done = true),
    () => (done = true),
  )
  while (!done && !(await waitingOnALock(payload))) {
    await Promise.race([settled, new Promise((resolve) => setTimeout(resolve, 20))])
  }
  return done
}
