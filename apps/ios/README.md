# Wellness for iPhone

The iPhone app. It shows the Wellness site in a web view, reads Apple Health and
posts to the cms ingest, `POST /api/health-sync/ingest`. The cms side of that is
`apps/cms/src/endpoints/healthSync.ts`, and the reasoning is ADR 0002 and
ADR 0003 in `docs/adr`.

The target and folder keep the name WellnessSync, from when the app only synced.

## Your team, bundle ID and domain

Three settings make a build yours: `DEVELOPMENT_TEAM`, `WELLNESS_BUNDLE_ID` and
`WELLNESS_DOMAIN`. `Config/Wellness.xcconfig` holds placeholders. Put yours in
`Config/Wellness.local.xcconfig`, which git ignores and which wins. The project
reads them for both targets and both configurations: the bundle IDs, the
Release server and site URLs (`https://` plus the domain) and the
`webcredentials:` associated domain all come from them. Debug keeps
`localhost`. The site vouches for the app through its `APPLE_APP_ID` setting,
which is the team ID and the bundle ID joined by a dot.

## Build and test

It has no dependencies to install. You need Xcode with an iOS Simulator. Run the
unit tests from the repo root, on any simulator that
`xcrun simctl list devices available` names:

```bash
xcodebuild test -project apps/ios/WellnessSync.xcodeproj -scheme WellnessSync -destination 'platform=iOS Simulator,name=iPhone 18 Pro'
```

The same command with `build` in place of `test` builds it. A Debug build talks
to the cms on `http://localhost:3001` and the site on `http://localhost:3000`.

## Layout

- `WellnessSync/Web`: the web view, which pages it may show, and what the app
  and the site say to each other. The site's side is
  `apps/site/src/lib/iosApp.ts`.
- `WellnessSync/Sync`: the request body, the response checks, the token format,
  the connected account, the weight and daily-totals cursors, the daily-totals
  window and aggregation, the sync engine, and the background delivery
  controller.
- `WellnessSync/Health`: the HealthKit anchored weight query, the cumulative
  daily statistics query, the observer query and background delivery registrar,
  and the permission request.
- `WellnessSync/Keychain`: where the sync token is kept.
- `WellnessSync/UI`: the site full screen, the Apple Health screen over it, how
  the app connects, and the words for each outcome.
- `WellnessSync/AppDelegate.swift`: launch-time observer registration,
  protected-data unlock retry, UIKit background task assertion, and shared live
  dependencies.
- `WellnessSyncTests`: Swift Testing tests, run by `xcodebuild test`.

## Connecting to Apple Health

Once someone is signed in and the phone is not connected, the app offers to
connect. One tap creates a sync token from inside the signed-in page, saves it in
the Keychain, asks for Health access and syncs. "Not now" is remembered, and the
Account page always has the button. When the connected member disconnects on the
Account page, the app forgets its token. A token that was refused for another
reason brings the offer back, and nothing replaces it without a tap.

The app keeps whose account it is connected to. When another member is signed in,
the Apple Health screen says so and offers to connect their account instead. The
rules, and how a phone connected by an older build learns its member, are in
`docs/specs/health-sync-api.md` under "Whose account the phone is connected to".

The app syncs each time it comes to the front, as well as in the background.
Every finished sync tells the open page, which reloads its readings. Only one
sync runs at a time: one asked for while another runs waits, then runs, and all
that waited together share that one run.

## Cursors and background delivery

- **Account (`sync.account`)**: the member and the server the cursors belong to.
  Connecting another member, another server, or a server whose database has lost
  the phone's last sync clears all three cursors. Connecting again as the same
  member keeps them. A restored database that still accepts the token takes the
  next sync, and then no longer looks like one that lost any: delete the app and
  connect again to send everything.
- **Weight cursor (`sync.weight.cursor`)**: the archived `HKQueryAnchor` of the
  last batch the cms accepted. It moves only after a verified 200 that accounts
  for every weight sent, and stays put when Health returns nothing at all so
  denied read access never skips weights once re-enabled.
- **Daily-totals cursors (`sync.dailyTotals.activeEnergy.lastDay`,
  `sync.dailyTotals.steps.lastDay`)**: independent civil `YYYY-MM-DD`
  checkpoints for active energy and steps. Each metric's first sync starts at
  `2014-01-01` local midnight (never `Date.distantPast` and never before year
  1000), and each cursor advances only when that metric had data in an accepted
  batch so turning on one metric later still sends its history without
  re-sending already-accepted days of the other. Later syncs recompute today
  plus the prior 7 calendar days (or back to that metric's checkpoint after a
  longer offline spell), splitting backfills into batches of at most 500.
- **Background delivery**: `WellnessSync.entitlements` enables
  `com.apple.developer.healthkit.background-delivery` (no `UIBackgroundModes`).
  On a fresh install, connecting requests Health authorization first, then
  executes one multi-descriptor `HKObserverQuery` and calls
  `enableBackgroundDelivery` for body mass (`.immediate`), active energy
  (`.hourly`) and steps (`.hourly`). On subsequent launches,
  `AppDelegate.application(_:didFinishLaunchingWithOptions:)` synchronously
  registers the observer query so background wakes find it active before any
  scene activates. Every observer wake wraps HealthKit's completion handler in
  `OnceCompletion` and a UIKit background task so the handler is called exactly
  once on every exit path, including failed posts, missing tokens, locked
  HealthKit errors and background time expiration. A type that could not be
  enabled, or an observer error, is logged under the category
  `backgroundDelivery`, by type and error code only.

## The Simulator check

The unit tests do not reach HealthKit, the Keychain, the network, the web view or
the screen. This check does, against a local site and cms on a scratch database.
Run it before a PR that changes how the app reads Health, shows the site or talks
to the cms. It can't cover signing in with a passkey: the app starts with a
session the check made.

It uses the e2e harness, whose `global-setup` drops, creates and seeds the
database named in `E2E_DATABASE_URL`, and whose cms server is the bare
`next dev`. Never point it at the dev database (the harness refuses it) or
production. The Debug build talks to localhost only.

1. Check the prerequisites: `docker info`, `nc -z -G 2 127.0.0.1 5433`, and
   `! lsof -nP -iTCP:3100 -iTCP:3101 -sTCP:LISTEN`. Run nothing else in
   `apps/cms` that uses `.next` at the same time.
2. Build the Debug app pointed at the check's ports, from the repo root:
   `xcodebuild build -project apps/ios/WellnessSync.xcodeproj -scheme WellnessSync -configuration Debug -destination 'platform=iOS Simulator,id=<device id>' -derivedDataPath <scratch>/ios-dd WELLNESS_SERVER_URL=http://localhost:3101 WELLNESS_SITE_URL=http://localhost:3100`
3. Open the simulator and install
   `<scratch>/ios-dd/Build/Products/Debug-iphonesimulator/WellnessSync.app` on it.
4. Stage 0, unreachable, with no servers running. In Health, add two weights at
   two different times, 1200 steps for today, and 250 kcal active energy for
   today. Open Wellness: it says it couldn't reach Wellness and offers "Try
   again".
5. Start the site and cms in the background, from `apps/cms`:
   `IOS_SIM_CHECK=1 SITE_PORT=3100 CMS_PORT=3101 E2E_DATABASE_URL=postgresql://wellness:wellness@localhost:5433/wellness_ios115 pnpm test:e2e ios-sim-check`
   and wait for its `IOS_SIM stage=1 session=` line.
6. Stage 1. Open Wellness with no session: it shows the sign-in page and offers
   nothing. Relaunch it with the launch arguments `-simulatorCheckSession` and
   the stage 1 session: it opens signed in and offers to connect Apple Health.
   Tap "Connect Apple Health" and allow all three types ("All recorded data").
   The app sends the 2 weights and today's activity total, and the spec logs
   `IOS_SIM stage=1 pass`.
7. Stage 2. Open the Weight page. In Health, add 1 more weight, 500 more steps
   for today, and 100 more kcal active energy for today, then go back to
   Wellness and tap nothing. It syncs as it opens, the new weight shows on the
   open page, and the spec verifies 3 weights and that today's single
   `daily-health-totals` row updated in place with +500 steps and +100 kcal,
   then logs `IOS_SIM stage=2 pass`.
8. Stage 3. The spec disconnects the member, as a browser would, and logs
   `stage=3 disconnected`. Add a fourth weight, in a later minute than the third
   (two in one minute share a time and count as one), and 200 more steps in
   Health and go back to Wellness: it says Apple Health was disconnected and
   offers to connect. Tap "Connect Apple Health". The spec verifies 4 weights
   and +200 steps, and logs `IOS_SIM stage=3 pass`.
9. Stage 4, a second member. Relaunch the app with the stage 4 session, open the
   Account page and tap "Connect Apple Health". The screen says whose account the
   phone syncs to and who is signed in. Tap "Connect your account instead". The
   spec verifies that the second member gets all 4 weights and today's steps,
   logs `IOS_SIM stage=4 pass`, and exits 0.
10. Close the simulator and drop the scratch database, in the container that
   publishes port 5433:
   `docker exec "$(docker ps -q --filter publish=5433)" psql -U wellness -d postgres -c 'DROP DATABASE IF EXISTS wellness_ios115 WITH (FORCE)'`.

The spec saves a screenshot of the weight tracker after each stage under
`apps/cms/test-results/ios-sim-check/`. A stage that times out is a failed
check.

## Physical device check (#60, #115)

Passkeys in the app need a real phone, the live site and Apple's copy of the
association file. Before the archive, check that
`https://<WELLNESS_DOMAIN>/.well-known/apple-app-site-association` answers 200
with JSON naming the app, and that
`https://app-site-association.cdn-apple.com/a/v1/<WELLNESS_DOMAIN>` shows the
same file. After the TestFlight install:

1. Open Wellness and sign in with the passkey.
2. Check that Background App Refresh is on for Wellness (Settings, General).
   iOS shares Health data in the background only with it on, and the app's Apple
   Health screen says so when it is off.
3. On a phone that was connected before the update, confirm it syncs with no
   setup and that the Apple Health screen offers no connection. On a new one,
   tap "Connect Apple Health" and allow all three types.
4. Scan a barcode, and allow the camera when iOS asks.
5. Close the app, open it again and confirm it is still signed in.

### Background delivery

HealthKit background delivery and observer wakes do not run in the iOS
Simulator (Apple's documentation). Verify background delivery on a physical
iPhone after TestFlight install in #60:

1. Install Wellness from TestFlight, sign in and connect Apple Health.
2. Confirm initial weights appear on `/weight`, daily active energy and steps
   appear in `/admin/collections/daily-health-totals`, and `/account` shows the
   new last-synced timestamp.
3. Return to the Home Screen without swiping Wellness away from the app
   switcher (force-quitting disables HealthKit background delivery) and lock
   the phone.
4. Locked-to-unlocked weight wake: record a weight sample while the phone is
   locked, wait about 1 minute, then unlock without opening Wellness.
   Within 1 to 2 minutes, confirm `/weight` and `/account` update automatically.
5. Hourly activity wake: record steps and active energy and leave Wellness
   closed for at least 65 minutes (iOS caps `stepCount` at hourly wakes and
   `activeEnergyBurned` uses `.hourly`). Confirm today's row in
   `/admin/collections/daily-health-totals` increases without opening the app.
6. Offline retry: turn on Airplane Mode, add a weight in Apple Health, wait 30
   seconds, turn Airplane Mode off, and wait for the next wake without opening
   Wellness. Confirm the weight arrives once with no duplicates.
7. Disconnect recovery: disconnect Apple Health on `/account` in a browser, add
   a weight in Apple Health, wait for a background wake, then open Wellness.
   Confirm it says Apple Health was disconnected and that nothing was lost, tap
   "Connect Apple Health", and confirm the held weight arrives once.
