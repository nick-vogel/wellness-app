import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'

let payload: Payload

describe('smoke', () => {
  beforeAll(async () => {
    const payloadConfig = await config
    payload = await getPayload({ config: payloadConfig })
  })

  it('is connected to this worker’s test database, not the dev one', async () => {
    const pool = (payload.db as unknown as { pool: { query: (sql: string) => Promise<{ rows: { current_database: string }[] }> } }).pool
    const result = await pool.query('select current_database()')
    expect(result.rows[0].current_database).toBe(
      `wellness_test_${process.env.TEST_RUN}_${process.env.VITEST_POOL_ID}`,
    )
  })
})
