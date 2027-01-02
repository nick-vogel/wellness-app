export type PrivacyHousehold = { members: string; operator: string; site: string }

type Settings = Partial<Record<'HOUSEHOLD_MEMBERS' | 'HOUSEHOLD_OPERATOR' | 'PUBLIC_SITE_URL', string>>

const hostOf = (url: string | undefined): string | undefined => {
  try {
    return new URL(url ?? '').host
  } catch {
    return undefined
  }
}

/**
 * Who the privacy policy at /privacy speaks for, from the site server's
 * settings. Each part reads on inside a sentence, so a server with no names set
 * still serves a true policy. The site imports this as
 * @wellness/privacy-household, from here so the cms unit suite covers it.
 */
export const privacyHousehold = (settings: Settings): PrivacyHousehold => ({
  members: settings.HOUSEHOLD_MEMBERS?.trim() || 'the members of one household',
  operator: settings.HOUSEHOLD_OPERATOR?.trim() || 'the person who runs this server',
  site: hostOf(settings.PUBLIC_SITE_URL) || 'this address',
})
