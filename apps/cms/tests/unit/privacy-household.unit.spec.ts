import { describe, expect, it } from 'vitest'

import { privacyHousehold } from '@/lib/privacyHousehold'

// What the policy's page does with these is checked in privacy.e2e.spec.ts.
describe('who the privacy policy speaks for', () => {
  it("is the household in the server's settings, at the site's own host", () => {
    expect(
      privacyHousehold({
        HOUSEHOLD_MEMBERS: ' Alex and Sam ',
        HOUSEHOLD_OPERATOR: 'Alex',
        PUBLIC_SITE_URL: 'https://wellness.example.com',
      }),
    ).toEqual({ members: 'Alex and Sam', operator: 'Alex', site: 'wellness.example.com' })
  })

  it('names nobody when the settings are missing, empty or not a URL', () => {
    const nobody = {
      members: 'the members of one household',
      operator: 'the person who runs this server',
      site: 'this address',
    }
    expect(privacyHousehold({})).toEqual(nobody)
    expect(privacyHousehold({ HOUSEHOLD_MEMBERS: ' ', HOUSEHOLD_OPERATOR: '', PUBLIC_SITE_URL: 'x' })).toEqual(nobody)
  })
})
