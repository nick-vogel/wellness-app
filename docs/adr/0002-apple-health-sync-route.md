# Apple Health reaches wellness through a native sync app and a per-user ingest token

Status: accepted, 2026-12-24. Records the route the spike on #49 picked, in this comment, for the epic #54. The server half lands in #56. Point 1's "sync-only, with no webview" was replaced on 2026-12-30 by [ADR 0003](0003-one-iphone-app.md).

## Decision

1. **A small native Swift app reads Apple Health on each phone and posts samples to the cms.** It is sync-only, with no webview, so it needs no associated domain file and no passkeys.
2. **The app authenticates with a per-user sync token, not a session.** A member creates, rotates and revokes it on `/account`. It is shown once, and the cms stores only its SHA-256.
3. **The token is not a Payload auth strategy.** Only `POST /api/health-sync/ingest` reads it. Every other route treats a request carrying only the token as signed out.
4. **An Apple Health reading is read-only for everyone, and its owner can delete it.** A deletion is remembered, so the next sync does not bring it back.

The request and response contract is in the code: `apps/cms/src/endpoints/healthSync.ts` for the endpoints, and `apps/cms/src/lib/healthSync.ts` for the token and what a sample must hold.

## Why a native app

Apple Health has no web or server API. HealthKit runs only inside native apps on the phone, so something on each phone has to read Health and send it on. The spike weighed four routes:

- **A native app with HealthKit** is the most hands-off. Background delivery wakes it when new samples land, so nobody opens anything. The Developer Program membership is already paid, and TestFlight internal testing skips App Store review. Its costs are a new build every 90 days and a newer Xcode about once a year.
- **A Shortcuts automation** costs less, but it has to fire on something that happens while the phone is in use, and it fails silently.
- **The Health export file** is manual every time, and uploading it would send our whole Health history. It is useful once, for a backfill, and not as a feed.
- **A third-party bridge** puts another company's app in front of all our Health data, behind a paid tier. That is not worth it for two people.

Every route shares one limit: the phone encrypts the HealthKit store when it locks, so a sync runs the next time the phone is unlocked, never at 3am.

## Why a token, and why it is not an auth strategy

A sync-only app cannot run a passkey ceremony, so it needs a credential of its own. That makes it a second credential on private health data. It is scoped as tightly as possible:

- **It authenticates one endpoint.** A Payload auth strategy runs on every request, so a token strategy would sign the phone in everywhere: `/api/users/me`, every collection and `/admin`. The ingest endpoint verifies the token inside its own handler instead, and sets the request's user only on that request.
- **Everywhere else it is ignored.** Payload's `extractJWT` reads `Authorization: Bearer` ahead of the cookie, and the passkey strategy's `jwtVerify` rejects a value that is not a JWT. So a request carrying only the sync token is signed out on every other route with no extra code, and `apps/cms/tests/int/health-sync-token-scope.int.spec.ts` proves it route by route.
- **It writes one member's data.** The ingest writes through the Local API with `req` and `overrideAccess: false`, so collection access resolves against the token's own member, and the request body cannot name another one.
- **A refusal says nothing about why.** Missing, malformed, wrong, rotated and revoked tokens all get the same 401 body.

## Why only the hash is stored

The token is 32 random bytes, 256 bits, as the enrollment token is. The cms stores the lowercase hex SHA-256 of the whole token string and never the plaintext, which leaves the server once, in the create or rotate response. A fast hash is enough here: a slow password hash protects a low-entropy secret, and nothing can brute-force 256 random bits. No client can write the hash field, admin role included, so nobody can plant a known hash on the other member's row.

## Consequences

- **Sync can stall silently.** HealthKit stops waking an app that fails to confirm a background update three times. `/account` shows when each member last synced, and a 200 from the ingest, even with no samples, counts as a sync.
- **A deleted Apple Health reading stays deleted until its owner deletes the record of that deletion.** No screen offers that yet.
- **Weight readings deleted in the Health app do not reach wellness.** The ingest only adds and updates.
- **A TestFlight build stops working on day 90.** Miss the upload and sync stops on both phones until the next one.
