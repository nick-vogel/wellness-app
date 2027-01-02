# One iPhone app shows the site and syncs Apple Health

Status: accepted, 2026-12-30, for #115. It replaces point 1 of [ADR 0002](0002-apple-health-sync-route.md), that the app is sync-only with no web view. The rest of ADR 0002 stands: the ingest, the per-user token and its scope, and the read-only readings.

## Decision

1. **The iPhone app shows the Wellness site in a web view and syncs Apple Health behind it.** The site stays the product. The app adds only what a website can't do.
2. **A member signs in inside the app with the same passkey.** The site serves `/.well-known/apple-app-site-association`, and the app carries the `webcredentials:wellness.example.com` entitlement. Apple allows a passkey in a web view only with both.
3. **The app creates the sync token itself.** It calls `POST /api/health-sync/token` from inside the signed-in page, in its own script world, and keeps the token in the Keychain. No screen shows a token.
4. **The app creates a token only when the member taps Connect.** A refused token is never replaced on its own, so disconnecting on the Account page stays disconnected.
5. **Only our own site opens in the app.** Any other link opens in Safari, and only our site can use the camera.

## Why the split was wrong

ADR 0002 kept the app sync-only because that needed no association file and no passkeys in the app. That saved setup once and cost every day: two icons for one product, and a token to copy from one to the other. Alex, 2026-12-30: "Having two apps (sync and a web app) is dumb".

A fully native app was not considered worth it. It would mean building every screen a second time and keeping both in step. In the web view, a site change reaches the phone with no new build.

## Why the token stays

The web view holds a session cookie, so the app could sync with that. It doesn't, for two reasons. A background wake runs before any page has loaded, and the session signs a request in everywhere, while the token opens only the ingest. The token also survives signing out, so the sync does not stop with it.

## Consequences

- **Passkeys in the app depend on a file Apple fetches.** Apple reads it through its own servers when the app installs or updates. So the site must serve it before a build that needs it reaches a phone, and it must never redirect.
- **The Simulator can't prove the passkey.** It has to be checked on a real phone against the live site. Safari keeps working whatever happens there.
- **The app and the site share a small contract**: `apps/site/src/lib/iosApp.ts` and `apps/ios/WellnessSync/Web/WebBridge.swift`. An old app build meets a new site, so a change there has to keep working with the build on the phones.
- **A phone holds one member's connection, and the page can be another's.** The token survives signing out, so the app keeps whose it is and asks the page who is signed in (#202, rules in `docs/specs/health-sync-api.md`).
- **The bundle ID, target and folder keep the name WellnessSync.** Changing the bundle ID would make it a different app to iOS and lose the token, the cursors and the Health permission.
- **A TestFlight build still stops working on day 90**, and now takes the app's icon with it. The site in Safari does not depend on it.
