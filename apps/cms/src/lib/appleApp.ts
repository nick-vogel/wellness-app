// The iPhone app the site vouches for in /.well-known/apple-app-site-association
// (ADR 0003): its Apple team ID and bundle ID, as `TEAMID.bundle.id`. A deploy
// sets APPLE_APP_ID on the site's server, and several apps go comma-separated.
// With none set the site vouches for no app, and passkeys fail inside the app.
// The site imports this as @wellness/apple-app, from here beside the other
// shared modules, so the cms unit suite covers it and the cms image never needs
// the site's source.
export const appleAppIds = (value: string | undefined = process.env.APPLE_APP_ID): string[] =>
  (value ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
