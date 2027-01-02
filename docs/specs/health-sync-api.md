# Health sync API

The contract between the Wellness iPhone app and the cms. Written for #56, extended for #57, read by #58 and #59. The reasoning is in [ADR 0002](../adr/0002-apple-health-sync-route.md). The code is `apps/cms/src/endpoints/healthSync.ts`, `apps/cms/src/lib/healthSync.ts`, and `apps/cms/src/collections/DailyHealthTotals.ts`.

## The sync token

- Shape: `wsync_` followed by 43 base64url characters (32 random bytes).
- The cms stores only the lowercase hex SHA-256 of the whole token, prefix included. The plaintext is returned once, in the create or rotate response.
- It authenticates `POST /api/health-sync/ingest` and nothing else. Any other `/api` route treats a request carrying only the token as signed out.

## `POST /api/health-sync/token` (create or rotate)

- Auth: the passkey session cookie. The iPhone app makes this call from inside the signed-in page (ADR 0003). A signed-out request, including one carrying only a sync token, gets `401 { "error": "Sign in first." }`.
- Body: none.
- Effect: generates a token and stores its hash and `createdAt` on the caller's own row. `lastSyncedAt` is left as it was. If a token already existed, its hash is overwritten, so the old token is refused from the next request on. That is rotation.
- `201`, header `Cache-Control: no-store`. `member` is the caller, whose token this is, by id and name alone. The app keeps its place in Apple Health per member, so it has to know (#202):

```json
{
  "token": "wsync_…",
  "createdAt": "2026-12-24T15:04:05.123Z",
  "member": { "id": 2, "name": "Sam" }
}
```

A server from before #202 sends no `member`, and an app from before it ignores the field. Each works with the other.

## Whose account the phone is connected to

The app keeps the connected member and the server's address beside its cursors. From inside the signed-in page it asks `GET /api/users/me` who is signed in, selecting only `name` and `syncToken.lastSyncedAt` (the id always comes along). That is the page's own session and an endpoint the site already uses. The app sends the server nothing about the member.

**When connecting keeps the place.** A member who connects again keeps every cursor, because re-sent days would be cut in the phone's time zone of today. The app clears all three cursors and sends everything from the start when:

- the member differs,
- the server's address differs, or
- the server's `lastSyncedAt` for the member is missing or older than the last sync the phone had accepted. That is a new or restored database. `DELETE` keeps `lastSyncedAt`, so a disconnect does not look like one.

A restored database that still accepts the phone's token is not noticed. The next sync moves the server's `lastSyncedAt` past the phone's own, so connecting again keeps the place too. Deleting the app and connecting again sends everything.

**A phone connected by a build from before #202** holds a token and no member. It stays connected and keeps its place. It learns its member after a sync that went through, the first time it has a signed-in page on screen whose `lastSyncedAt` equals its own last sync, to the millisecond. Both are the `syncedAt` of the same ingest, and a member has one live token, so only the owner's can match. The app checks after it opens and syncs, and on each page change until it knows.

- If it can't ask (signed out, offline, or a server error), nothing changes. It keeps syncing as before and asks again the next time.
- If its last sync went through, no sync is running and the times differ, the signed-in member isn't the one it is connected to. The Apple Health screen then says "another Wellness account", because the app has no name for it.
- If it is connected again before it learned its member, equal times keep the place and anything else starts over.

**Connecting never uses a token of unknown owner.** The app uses the token it holds again only when it knows that token is the signed-in member's. Otherwise it makes a new one. iOS keeps the Keychain when the app is deleted, so a fresh install can hold another member's token. If the app can't ask who is signed in, it says so and sends nothing.

**When someone else is signed in**, the Apple Health screen names the connected account and offers to connect this one instead. Nothing changes without that tap. The first member's token is not revoked: the phone forgets it, and the member's Account page says "Connected" until they disconnect there. After a disconnect on the Account page the phone forgets its token only when it knows the token was that member's and has not been replaced since. In doubt it keeps the token, and a dead one is refused at the next sync.

**A sync that runs during the change** belongs to the old account. It sends no further batch and saves no cursor and no status.

## `DELETE /api/health-sync/token` (revoke)

- Auth: as above.
- Effect: clears the hash and `createdAt` on the caller's own row, and keeps `lastSyncedAt`. A sync the server is already saving still goes through and is still recorded, but the token's next request gets `401`. Idempotent.
- `200 { "revoked": true }`.

## `POST /api/health-sync/ingest`

- Auth: header `Authorization: Bearer wsync_<43 chars>`, exactly. No cookie is read, even when one is sent.
- Headers: `Content-Type: application/json`. No `Origin` is needed.
- Body. Unknown top-level keys are ignored:

```json
{
  "timeZone": "America/New_York",
  "weights": [
    { "recordedAt": "2026-12-24T07:02:11.000Z", "weightKg": 81.2 }
  ],
  "dailyTotals": [
    {
      "dayStart": "2026-12-24T05:00:00.000Z",
      "activeEnergyKcal": 420.5,
      "steps": 8412
    }
  ]
}
```

### Top-level fields

- `weights`: optional array, default `[]` when omitted. Explicit `null` or any non-array returns `400`. An empty or absent array is a valid request: it records a sync and writes nothing else. At most **500** items per request. Split a larger backfill into requests of up to 500.
- `dailyTotals`: optional array, default `[]` when omitted. Explicit `null` or any non-array returns `400`. At most **500** items per request.
- `timeZone`: optional when `dailyTotals` is omitted or empty `[]`; **required** when `dailyTotals` is non-empty. Whenever present (not omitted), must be a valid IANA time zone name (`UTC`, `GMT`, or `Area/Location[/Sub]` accepted by `Intl.DateTimeFormat`, such as `"America/New_York"` or `"Asia/Tokyo"`). Raw offsets (`"-05:00"`) and legacy abbreviations (`"EST"`) are refused.

### `weights` item fields

- `recordedAt`: an ISO 8601 date and time that **must carry a zone designator** (`Z` or `±hh:mm`) and represent a real calendar date (no rollover such as Feb 30). A weight dated before 1900 in UTC is `rejected`. The cms normalizes it to UTC with millisecond precision, and the normalized value is the upsert key. Send HealthKit's sample `startDate` with milliseconds (`ISO8601DateFormatter` with `.withInternetDateTime` and `.withFractionalSeconds`).
- `weightKg`: a finite number, at least 0.1 and at most 680.388555 (1500 lb). A smaller value, such as 0.1 lb, is `rejected`. The cms rounds it to 6 decimal places. Read it from HealthKit with `HKUnit.gramUnit(with: .kilo)`.

### `dailyTotals` item fields

- `dayStart` (required): an ISO 8601 date and time with a zone designator (`Z` or `±hh:mm`) representing a real calendar date (year `>= 1`, no rollover), normally HealthKit's `HKStatistics.startDate` for that 1-day bucket. When `dayStart` carries a numeric offset (`±hh:mm`), the cms files the bucket under the local calendar date (`YYYY-MM-DD`) stated in `dayStart` itself so a newer phone tzdata never shifts a day; when `dayStart` carries `Z`, the cms cuts `date` in the batch's `timeZone` rather than UTC or household settings. Rejected if the resolved date is after today in `timeZone` (with a 5-minute clock-skew allowance).
- `activeEnergyKcal` (optional if `steps` is provided): finite number, `>= 0` and `<= 50000`, rounded to 2 decimal places. Read from HealthKit with `HKUnit.kilocalorie()`. Explicit `null` is rejected.
- `steps` (optional if `activeEnergyKcal` is provided): finite non-negative integer, `>= 0` and `<= 500000`. Read from HealthKit with `HKUnit.count()` and send `Int(value.rounded())`. Explicit `null` is rejected.
- At least one of `activeEnergyKcal` or `steps` must be provided on each item; omitting both is `rejected`.

### Day cutting, travel, and Swift client contract (#59)

- Before running `HKStatisticsCollectionQuery` (with `.cumulativeSum` and `intervalComponents: DateComponents(day: 1)`), snapshot `let timeZone = TimeZone.current` once, set `calendar.timeZone = timeZone`, anchor at `calendar.startOfDay(for: now)`, and send that exact `timeZone.identifier` as `timeZone` alongside each bucket's `statistics.startDate` formatted in that snapshot zone's offset with a colon (`±hh:mm`, or `Z` at offset 0) as `dayStart`. That guarantees `timeZone` and `dayStart` stay consistent even across a mid-flight time zone change and prevents tzdata skew between iOS and the server from shifting a day.
- Rows are keyed uniquely on `(member, date)` where `date` is `YYYY-MM-DD`, and each row stores the `timeZone` that last cut and updated it.
- Same-day travel (for example, syncing in `America/New_York` in the morning and `America/Los_Angeles` in the afternoon) cuts both buckets to the same local `YYYY-MM-DD` date, replaces the single row's totals in place, and updates its `timeZone` to the latest batch's zone. Historical days not re-sent retain their original `date` and `timeZone`.
- Eastbound travel (for example, `Asia/Tokyo` while UTC is still on the previous calendar day) is accepted because the future-day guard runs in the batch's `timeZone`.

### Refusals of the whole request

All top-level validation runs before any database write. Nothing is written (neither `weights` nor `dailyTotals`) and `lastSyncedAt` does not change.

- `401 { "error": "Sync token missing, wrong or revoked." }` with header `WWW-Authenticate: Bearer`. One body covers a missing, malformed, wrong, rotated and revoked token, so the response does not say which.
- `400 { "error": "Send a JSON object." }` when the body is not a JSON object.
- `400 { "error": "weights must be an array." }` when `weights` is present and not an array (including `null`).
- `400 { "error": "Send at most 500 weight samples per request." }` when `weights.length > 500`.
- `400 { "error": "dailyTotals must be an array." }` when `dailyTotals` is present and not an array (including `null`).
- `400 { "error": "Send at most 500 daily totals per request." }` when `dailyTotals.length > 500`.
- `400 { "error": "timeZone must be a valid IANA time zone name." }` when `timeZone` is present and invalid (including `null` or `""`).
- `400 { "error": "timeZone is required when dailyTotals is non-empty." }` when `dailyTotals.length > 0` and `timeZone` is omitted.
- `500 { "error": "Sync failed. Try again." }` for an unexpected server error. Items processed before it may already be stored. Retrying the same batch is safe, because the ingest is idempotent, so keep the cursor and retry.

### Each weight sample

In array order, for the token's member, with source `apple-health`:

1. Its owner deleted the reading at this `recordedAt`: `deleted`, nothing written.
2. An Apple Health reading exists at this `recordedAt` with the same `weightKg`: `unchanged`.
3. One exists with a different `weightKg`: the weight is updated, `updated`.
4. None exists: a reading is created, `created`.
5. The sample fails validation (not an object, a bad, zoneless, or impossible `recordedAt`, a `weightKg` out of range, or more than 5 minutes in the future): `rejected`, with `error`. The other samples still go through. A rejection is permanent, so the app moves past it.

### Each daily total

In array order, for the token's member, keyed on `(member, date)`:

1. The item fails validation (not an object, a bad, zoneless, or impossible `dayStart`, a date in the future in `timeZone`, invalid `activeEnergyKcal` or `steps`, or neither metric present): `rejected`, with `error`. Sibling items still go through.
2. No row exists for `(member, date)`: a row is created with the provided metrics and `timeZone`, `created`.
3. A row exists and the resolved `activeEnergyKcal`, `steps`, and `timeZone` all match what is stored: `unchanged`.
4. A row exists and any resolved value differs: each provided metric replaces the stored value (never adds to it; an omitted metric keeps the stored value), `timeZone` updates to the batch's `timeZone`, `updated`. Multiple items in one batch resolving to the same `date` apply in order against the same row.

### Response

`200`, after which `lastSyncedAt` on the member's row equals `syncedAt`:

```json
{
  "syncedAt": "2026-12-24T15:04:05.123Z",
  "weights": {
    "received": 4,
    "created": 1,
    "updated": 0,
    "unchanged": 1,
    "deleted": 1,
    "rejected": 1,
    "results": [
      { "index": 0, "recordedAt": "2026-12-24T07:02:11.000Z", "status": "created" },
      { "index": 1, "recordedAt": "2026-12-23T07:01:40.000Z", "status": "unchanged" },
      { "index": 2, "recordedAt": "2026-12-20T07:00:02.000Z", "status": "deleted" },
      { "index": 3, "status": "rejected", "error": "weightKg must be at least 0.1 and at most 680.388555." }
    ]
  },
  "dailyTotals": {
    "received": 3,
    "created": 1,
    "updated": 1,
    "unchanged": 0,
    "rejected": 1,
    "results": [
      { "index": 0, "date": "2026-12-24", "status": "created" },
      { "index": 1, "date": "2026-12-23", "status": "updated" },
      { "index": 2, "date": "2026-12-25", "status": "rejected", "error": "dayStart can't be in the future." }
    ]
  }
}
```

Both `weights` and `dailyTotals` are always present on a `200` response (with zero counts and `results: []` when omitted or empty). Each `results` array has one entry per input item in input order. `recordedAt` is absent when a weight item had no parseable `recordedAt`; `date` is absent when a daily total item had no parseable `dayStart`.

## Try it with curl

```bash
curl -sS -X POST "https://<host>/api/health-sync/ingest" \
  -H "Authorization: Bearer $WELLNESS_SYNC_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"timeZone":"America/New_York","weights":[{"recordedAt":"2026-12-24T07:02:11Z","weightKg":81.2}],"dailyTotals":[{"dayStart":"2026-12-24T05:00:00Z","activeEnergyKcal":420.5,"steps":8412}]}'
```

## Access and deletion semantics

### Weight readings (`weight-readings`)

An Apple Health reading is read-only everywhere, `/admin` and the admin role included, and no reading's source can change. Its owner can delete one, in `/admin` or with `DELETE /api/weight-readings/:id`. That records a `weight-reading-deletions` entry for (member, `recordedAt`), and the ingest reports that sample as `deleted` from then on. The owner can delete that entry with `DELETE /api/weight-reading-deletions/:id`, and the next sync brings the reading back. No screen offers that yet.

### Daily health totals (`daily-health-totals`)

A member's daily health totals are readable by their owner only, everywhere, `/admin` and the admin role included. Creating and updating rows are server-only via `POST /api/health-sync/ingest`: generic REST `POST`/`PATCH`, GraphQL create/update mutations, and `/admin` editing are refused for both members and admins. Its owner can delete a row in `/admin` or with `DELETE /api/daily-health-totals/:id`. Unlike weight readings, daily totals have no deletion tombstone: they are cumulative day aggregates, so if the phone syncs that day again, the row is cleanly recreated from HealthKit.
