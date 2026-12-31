import { describe, expect, it } from 'vitest'

import { allowDrizzlePush } from '@/lib/push-guard'

// Pins the guard's OFF-behavior (review advisory): the int suite only proves
// push still works for localhost; nothing else asserts it actually refuses
// the prod host. If PROD_DB_HOSTS changes, change this test with it.

describe('allowDrizzlePush', () => {
  it('allows push for dev and test databases', () => {
    expect(allowDrizzlePush(undefined, 'postgresql://wellness:x@localhost:5433/wellness_test')).toBe(true)
    expect(allowDrizzlePush('development', 'postgresql://wellness:x@localhost:5433/wellness')).toBe(true)
    expect(allowDrizzlePush('test', undefined)).toBe(true)
  })

  it('refuses push whenever the URL targets the prod host, regardless of NODE_ENV', () => {
    const prod = 'postgresql://wellness_user:x@203.0.113.10:5432/payload_wellness'
    expect(allowDrizzlePush(undefined, prod)).toBe(false)
    expect(allowDrizzlePush('development', prod)).toBe(false)
    expect(allowDrizzlePush('production', prod)).toBe(false)
    expect(allowDrizzlePush(undefined, 'postgresql://wellness_user:x@prod-db:5432/payload_wellness')).toBe(false)
  })

  it('refuses push under NODE_ENV=production regardless of host', () => {
    expect(allowDrizzlePush('production', 'postgresql://wellness:x@localhost:5433/wellness_test')).toBe(false)
  })
})
