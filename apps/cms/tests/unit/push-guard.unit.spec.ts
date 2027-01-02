import { describe, expect, it } from 'vitest'

import { allowDrizzlePush } from '@/lib/push-guard'

// Pins the guard's OFF-behavior (review advisory): the int suite only proves
// push still works for localhost; nothing else asserts it actually refuses
// a database elsewhere.

describe('allowDrizzlePush', () => {
  it('allows push for a database on this machine', () => {
    expect(allowDrizzlePush(undefined, 'postgresql://wellness:x@localhost:5433/wellness_test')).toBe(true)
    expect(allowDrizzlePush('development', 'postgresql://wellness:x@127.0.0.1:5433/wellness')).toBe(true)
    expect(allowDrizzlePush('test', 'postgresql://wellness:x@[::1]:5433/wellness')).toBe(true)
  })

  it.each([
    ['an address', 'postgresql://app:x@203.0.113.10:5432/app'],
    ['a host name', 'postgresql://app:x@prod-db:5432/app'],
    ['a name that starts like a local one', 'postgresql://app:x@localhost.example.com/app'],
    ['a local host that the query overrides', 'postgresql://app:x@localhost/app?host=203.0.113.10'],
    ['several hosts', 'postgresql://app:x@localhost:5432,203.0.113.10:5432/app'],
    ['no host', 'postgresql:///app'],
    ['no URL', 'localhost/app'],
    ['an empty setting', ''],
    ['no setting', undefined],
  ])('refuses push for %s, whatever NODE_ENV says', (_, url) => {
    expect(allowDrizzlePush(undefined, url)).toBe(false)
    expect(allowDrizzlePush('development', url)).toBe(false)
  })

  it('refuses push under NODE_ENV=production regardless of host', () => {
    expect(allowDrizzlePush('production', 'postgresql://wellness:x@localhost:5433/wellness_test')).toBe(false)
  })
})
