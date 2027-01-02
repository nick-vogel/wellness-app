// Relying-party identity for both WebAuthn ceremonies. The rp ID is the
// site's hostname; in dev the site (3000) and the admin (3001) are separate
// origins on the same rpID (localhost), so both are expected origins. In
// prod both live on one domain behind Traefik path routing.
const siteUrl = process.env.PUBLIC_SITE_URL || 'http://localhost:3000'
const cmsUrl = process.env.PUBLIC_CMS_URL || 'http://localhost:3001'

export const rpName = 'Wellness'
export const rpID = new URL(siteUrl).hostname
export const expectedOrigins = [...new Set([new URL(siteUrl).origin, new URL(cmsUrl).origin])]
export const publicSiteUrl = siteUrl

// From the public address, not NODE_ENV: a self-hosted copy runs a production
// build on http://localhost, where not every browser takes a Secure cookie.
export const secureCookies = new URL(siteUrl).protocol === 'https:'
