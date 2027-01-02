import { describe, expect, it } from 'vitest'

import { pathAfterSignIn } from '@/lib/auth/pathAfterSignIn'

const asked = (address: string) => pathAfterSignIn(`?redirect=${encodeURIComponent(address)}`)

// passkey.e2e.spec.ts follows it through a real sign-in.
describe('where the admin goes after sign-in', () => {
  it('is the admin page that was asked for', () => {
    expect(asked('/admin/meal-builder')).toBe('/admin/meal-builder')
    expect(asked('/admin/collections/foods?limit=10')).toBe('/admin/collections/foods?limit=10')
  })

  it('is the dashboard when no page was asked for', () => {
    expect(pathAfterSignIn('')).toBe('/admin')
  })

  it.each([
    '//evil.example',
    '/\\evil.example',
    '/\t/evil.example',
    'https://evil.example/admin',
    'javascript:alert(1)',
  ])('is the dashboard, never %j', (address) => {
    expect(asked(address)).toBe('/admin')
  })
})
