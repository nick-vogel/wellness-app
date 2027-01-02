# wellness

A private meal-planning and workout site for one household of two members, with an iPhone app. The code is public, the household is not. Named "wellness" so weight tracking and other health areas can join later.

Issue tracker: GitHub issues in this repo. A number from before the first public commit (`wellness#123`) points at a private archive.

## This repo is public

**Everything a push carries is published at once and can't be taken back:** files, file names, commit messages, authors, branch and tag names. So are the title, body and comments of a pull request or an issue, each CI log line, and each artifact.

- **Never write** a member's name or email, anything they ate, weighed or did, the live domain, a server's address or host name, an Apple team ID or bundle ID, a login, or the name of another project or client of the maintainer. Tests, comments and examples use Alex and Sam, `example.com`, and the addresses of RFC 5737 (`203.0.113.10`).
- **The check:** `pnpm guard:install` once in a clone writes the pre-push hook, which refuses a push that holds a private word, a secret or a real address. Never push with `--no-verify`. The word list is outside the repo (`scripts/check-private.mjs` says where), so a failure names a line of it, never the word. Don't write the word anywhere either.
- **Text that no push carries needs the check by hand:** pipe a pull request's or an issue's title and body through `pnpm check:private --stdin` before you post it.
- A new name, person, domain or account goes on the word list the day it turns up. The list is a floor: a private detail in new words passes it, so read your own diff.
- **A security problem does not go in a public issue.** Tell the maintainer, or use a private security advisory.
- While `scripts/export-public` is in your checkout, you are in the private archive: a new file there also joins `allowlist.txt` or `private.txt`, in the change that adds it.

## Stack

- Monorepo: `apps/cms` (Payload 3 + Next.js admin/API), `apps/site` (TanStack Start + Vite + Nitro SSR), `packages/types` (a .d.ts COPY of generated payload-types, never a .ts re-export).
- Two services (cms, site), path-routed on one domain (`/admin`, `/api`, `/_next` to cms; `/` to site), on one Postgres.
- Auth: passkeys (WebAuthn) via a custom Payload AuthStrategy. NOT Payload's built-in login.
- Long sessions (30+ days) are a hard requirement.
- No analytics. No media storage (no images).
- `apps/ios`: the Wellness iPhone app (target `WellnessSync`), a SwiftUI app with no dependencies. It shows the site in a web view (ADR 0003), reads Apple Health and posts to `POST /api/health-sync/ingest` (contract `docs/specs/health-sync-api.md`, ADR 0002). Not a pnpm package.
- The site and the app talk through `apps/site/src/lib/iosApp.ts` and `apps/ios/WellnessSync/Web/WebBridge.swift`. Change the two together, and keep the site working with the build already on the phones.
- pnpm; containers/CI pin node:22 LTS (local newer Node needs `payload run --use-swc`).

## Environment variables

**The maintainer's local values come from SOPS, not from a `.env`.** The CMS reads `~/.config/sops/envs/wellness/local.env` (`SOPS_ENV_DIR` overrides the folder), from a private secrets repo, through `scripts/with-env.mjs`.

- The order, highest first: the SOPS file, then `apps/cms/.env`, then the shell. A stray `.env` value loses, and the wrapper names it. A clone with no secrets repo copies `apps/cms/.env.example` to `apps/cms/.env`.
- Through the wrapper, in `apps/cms`: `dev`, `devsafe`, `test:e2e`, `test:e2e:full`, `generate:types`, `generate:importmap`, `migrate:create`, `build:local`, `start:local` and `gate`. The wrapper runs a fixed command per profile and refuses any other, because it holds every decrypted value. Never run `sops` yourself, and never read a `.env`.
- Bare: `build` and `start` (the Docker image), `payload` (CI runs `pnpm payload migrate` with its job env), `lint`, `typecheck`, `test:unit` and `test:int`, which take their database and secret from `test.env`. CI runs these bare and holds no age key. The seven `payload run` operator scripts (`seed:users`, `enroll`, `seed:nutrition`, `backfill:grams`, `verify:nutrition`, `seed:workouts`, `verify:workouts`) and the three e2e order gates stay bare too. The site reads no secret, so all its scripts stay bare.
- Per-lane names: `E2E_DATABASE_URL`, `CMS_PORT`, `SITE_PORT`, `PUBLIC_CMS_URL` and `PUBLIC_SITE_URL`. A lane sets them in its shell; they never go in `local.env`. Every lane shares the dev database, so `DATABASE_URL` is in `local.env`.
- The SOPS file wins over the shell, so a wrapped process cannot be pointed at another database from outside. That is why the e2e suite's CMS server runs the bare `next dev`, never `pnpm dev`.
- Never put `NODE_ENV` in an env file: the wrapper would set it for `next build`, which breaks the build.
- `pnpm env:check` (repo root) audits the local env by name and prints no value. `pnpm test:scripts` runs the wrapper's own tests.

## Settings of a live install

What the code can't know, the site's server is told: `PAYLOAD_URL`, `PUBLIC_SITE_URL`, `APPLE_APP_ID` (the iPhone app the site vouches for, team ID and bundle ID joined by a dot: without it passkeys fail in the app), and `HOUSEHOLD_MEMBERS` and `HOUSEHOLD_OPERATOR` (the names on `/privacy`). The cms takes `DATABASE_URL`, `PAYLOAD_SECRET` and `PUBLIC_SITE_URL`.

## Deploys

- **A merge to `main` deploys.** The deploy jobs in `.github/workflows/build-and-deploy.yml` run where the repository variable `DEPLOY_ENABLED` is `true`, on `main` alone, with secrets from the `production` environment. `scripts/deploy/README.md` lists them.
- **No workflow uses `pull_request_target` or `workflow_run`, uploads an artifact, or gives a whole job a secret.** `scripts/lib/workflow-guard.test.mjs` holds the files to it. A step that can print a row, a host or an address prints nothing of it (`scripts/deploy`).
- A migration starts only after its encrypted backup is confirmed.
- Every migration is expand/contract: the new schema serves the old code until the deploy is done.

## Shell

Commands run in zsh on macOS, and the shell keeps its folder from one call to the next.

- **Stay in the repo root.** Read a file by its path from there (`cat apps/cms/src/lib/day.ts`), run a script with `pnpm --dir apps/cms test:unit`, and put anything else in a subshell: `(cd apps/cms && npx eslint src/lib/day.ts)`. A bare `cd apps/cms` is still in force in the next call, where the same `cd` fails.
- **Brace a variable before a colon:** `git show "${sha}:apps/cms/package.json"`. In `$sha:apps`, zsh reads `:a` as "make absolute", and git is asked for a path that is not there.
- **A time limit is the Bash tool's `timeout` with `run_in_background: true`,** one command to a call. At the limit the command stops, and so does what it started. Without `run_in_background` it moves to the background and runs on. macOS has no `timeout` command.
- **Keep temporary files in one folder, named for the work, and remove that folder:** `rm -rf "$TMPDIR/weight-check"`. Other sessions share `$TMPDIR`. Claude Code refuses the whole command, the work in front of the `rm` included, when a variable is followed by braces or a star (`"$TMPDIR"/{a,b}.log`) or the path comes from `$(...)`.

## iOS app (`apps/ios`)

- **The Xcode project is hand-written.** `project.pbxproj` uses folders synchronized with the file system (objectVersion 77), so a new `.swift` file in `WellnessSync/` or `WellnessSyncTests/` joins its target with no project edit. `xcodegen` and `tuist` are not used. Do not add them.
- **Test:** from the repo root, `xcodebuild test -project apps/ios/WellnessSync.xcodeproj -scheme WellnessSync -destination 'platform=iOS Simulator,name=iPhone 18 Pro,OS=27.2'`. Any installed iOS Simulator works (`xcrun simctl list devices available`). The tests cover the sample-to-request mapping, daily-total window and aggregation, response handling, sync cursors, background observer completion handling, when the app connects or offers to, whose account it is connected to, and which pages it shows. The HealthKit queries, the Keychain, the web view and the UI are covered by the Simulator check; background delivery wakes and passkeys in the app cannot run in the Simulator and are verified on a physical device.
- **Build:** the same command with `build`. Debug points at the cms on `http://localhost:3001` and the site on `http://localhost:3000`. A lane on other ports adds `WELLNESS_SERVER_URL=http://localhost:<CMS_PORT> WELLNESS_SITE_URL=http://localhost:<SITE_PORT>` to the `xcodebuild` line. Release points at `https://` plus `WELLNESS_DOMAIN` and keeps App Transport Security strict: only Debug's `Info-Debug.plist` allows local networking.
- **The team ID, bundle ID and domain live in `apps/ios/Config`** (`DEVELOPMENT_TEAM`, `WELLNESS_BUNDLE_ID`, `WELLNESS_DOMAIN`): placeholders in `Wellness.xcconfig`, and the real ones in `Wellness.local.xcconfig` beside it, which git ignores. Nothing else in `apps/ios` names them. A build for a phone needs the local file.
- **Signing is automatic.** The maintainer makes and uploads the archive in Xcode. To check a Release build without signing, run `xcodebuild archive` with `-destination 'generic/platform=iOS'` and `CODE_SIGNING_ALLOWED=NO`.
- **The site must serve `/.well-known/apple-app-site-association` before a build reaches a phone.** Apple reads it when the app installs or updates, and passkeys in the app need it. Never put a redirect or a sign-in in front of it.
- **`PrivacyInfo.xcprivacy` declares the data the app sends and its use of `UserDefaults`.** App Store Connect rejects an upload that uses a required reason API the file doesn't list, so a new one goes in it.
- **The app icon is rendered from the site's** `apps/site/icons/icon.svg` by `pnpm build:icons` in `apps/cms`.
- The Simulator check, which syncs against a scratch database through the e2e harness, is in `apps/ios/README.md`.
- **It stays out of CI, like the e2e suite.** No workflow builds it, and `apps/ios` is in no deploy paths filter. Run `xcodebuild test` before opening a PR that touches `apps/ios`.

## Conventions

- The seeds read a household folder: two workbooks (`Nutrition.xlsx`, `Workout Plans.xlsx`) and `members.json` (each member's name, email, template sheets and explicit targets). `SEED_DATA_DIR` names it; the household's own is never in this repo. They are the ground truth for the meal and workout data models, so read the demo ones in `apps/cms/seed-demo` before touching either model (`pnpm build:demo-data` rewrites its workbooks). A seed adds only what the folder has not delivered before (`apps/cms/src/seed/seed-run.ts`): a rerun never overwrites or revives, and `SEED_OVERWRITE=1` on one command imports again. No member name, email or target goes in code.
- The day conditional is OATMEAL (the sheets say "smoothie"; smoothies are gone). Model it as a gating food, not a hardcoded flag: a food can be marked "other meals are conditional on this food."
- Foods can be combos (components: other foods + qty); a combo's macros compute from its components.
- Payload rules: types from generated `payload-types.ts` via the types package; pass `req` + `overrideAccess: false` on user-scoped Local API calls; admin components referenced as strings, never imported.
- Coding standards: `docs/coding-standards.md`. It is the rule set a change is reviewed against, and `/code-review` reads it as the Standards axis. Read it before writing a comment, adding a test, or deciding what cleanup a change carries.
- **The Playwright e2e suite is a LOCAL gate, not a CI job.** CI runs lint, typecheck, unit and integration, and builds the cms image. Run `pnpm test:e2e:full` in `apps/cms` before opening a PR that touches `apps/site`.
  - **The specs are ORDER-INDEPENDENT.** Any single spec file, and any single `-g` test, is a valid check on its own. Each spec provisions the state it asserts on and deletes only what it created. If you add a spec, follow the four rules in `docs/e2e-contract.md`.
  - It needs Postgres on `localhost:5433`. `pnpm test:e2e` also needs ports 3000 and 3001 free.
  - **`pnpm test:e2e:full` is the whole suite, in four Playwright runs at once** (`apps/cms/scripts/e2e-parts.mjs`). Each run takes free ports and a database of its own, so it needs no lane values and no lock. On a busy machine use `--parts=2`. For one spec or one `-g` test, use `pnpm test:e2e <file>`.
- **To see how a page of the site behaves, render it: write a throwaway spec in `apps/cms/tests/page/<name>.page.spec.tsx` and run `pnpm --dir apps/cms exec vitest run --root tests/page`.** The config is in that folder. `openPage` beside it opens any route for a signed-in member, in jsdom with the site's own React and router, and the spec plays the cms by stubbing `fetch`. It needs no Docker. Remove the spec when you have your answer: a page's lasting tests are the browser ones, and CI runs neither.
- Invite-only auth. No open signup path, ever.
- No em-dashes in any UI copy or seed text.
- The site NEVER defines `src/routes/api.*` routes (they collide with the proxy's `/api` -> cms path routing in prod). If the site ever needs its own server routes, name them `site-api.*`.
