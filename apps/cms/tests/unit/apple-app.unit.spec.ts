import { describe, expect, it } from 'vitest'

import { appleAppIds } from '@/lib/appleApp'

// The site's apple-app-site-association route serves this list. The browser
// suite (apple-health.e2e.spec.ts) checks the served body.
describe('the apps the site vouches for', () => {
  it('is every comma-separated app in APPLE_APP_ID, trimmed', () => {
    expect(appleAppIds(' ABCDE12345.com.example.one, ABCDE12345.com.example.two ,')).toEqual([
      'ABCDE12345.com.example.one',
      'ABCDE12345.com.example.two',
    ])
  })

  it('is none when APPLE_APP_ID is not set, or set empty', () => {
    expect(appleAppIds(undefined)).toEqual([])
    expect(appleAppIds('')).toEqual([])
  })
})
