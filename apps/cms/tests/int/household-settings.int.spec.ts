import { getPayload, Payload } from 'payload'
import config from '@/payload.config'

import { describe, it, beforeAll, expect } from 'vitest'
import type { User } from '@/payload-types'

let payload: Payload
let member: User

describe('household-settings global', () => {
  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    member = await payload.create({
      collection: 'users',
      data: { name: 'Alex', email: 'alex-settings@example.com' },
    })
  })

  it('defaults the timezone to America/New_York', async () => {
    // An earlier spec file may have stored a row, and the default only fills in without one.
    await (payload.db as unknown as { pool: { query: (sql: string) => Promise<unknown> } }).pool.query(
      'DELETE FROM household_settings',
    )
    const settings = await payload.findGlobal({
      slug: 'household-settings',
      user: member,
      overrideAccess: false,
    })
    expect(settings.timezone).toBe('America/New_York')
  })

  it('is editable by a signed-in member (the admin path)', async () => {
    const updated = await payload.updateGlobal({
      slug: 'household-settings',
      data: { timezone: 'America/Chicago' },
      user: member,
      overrideAccess: false,
    })
    expect(updated.timezone).toBe('America/Chicago')

    // Restore so other suites see the default.
    await payload.updateGlobal({
      slug: 'household-settings',
      data: { timezone: 'America/New_York' },
      user: member,
      overrideAccess: false,
    })
  })

  it('rejects anonymous reads and writes', async () => {
    await expect(
      payload.findGlobal({ slug: 'household-settings', overrideAccess: false }),
    ).rejects.toThrow()
    await expect(
      payload.updateGlobal({
        slug: 'household-settings',
        data: { timezone: 'America/Chicago' },
        overrideAccess: false,
      }),
    ).rejects.toThrow()
  })
})
