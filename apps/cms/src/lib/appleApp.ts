// The iPhone app the site vouches for in /.well-known/apple-app-site-association
// (ADR 0003): its Apple team ID and bundle ID, as `TEAMID.bundle.id`. A deploy
// sets APPLE_APP_ID on the site's server, and several apps go comma-separated.
// The default is the household's own app, so a server with no APPLE_APP_ID
// serves the body the phones were installed against. The site imports this as
// @wellness/apple-app, from here beside the other shared modules, so the cms
// unit suite covers it and the cms image never needs the site's source.
export const DEFAULT_APPLE_APP_ID = 'YOURTEAMID.com.example.wellness'

export const appleAppIds = (value: string | undefined = process.env.APPLE_APP_ID): string[] =>
  (value ?? DEFAULT_APPLE_APP_ID)
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
