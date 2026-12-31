# Wellness

A meal planner and workout log for one household. Each member has their own
macro targets and day templates, the household shares its dinners, foods and
workout programs, and an iPhone app adds barcode scanning and Apple Health sync.

It is built for a handful of people who know each other, and it shows:

- **Invite only.** There is no sign-up page. Members are listed in a file and
  created by a seed script, and each one enrolls a passkey from a one-time link.
  No passwords exist.
- **No ads, no analytics, no tracking.** A barcode picture is read on the phone
  and never leaves it; only the number is looked up.
- **A plausible wrong number is the worst failure.** Where a value is unknown or
  a parse is ambiguous, the app shows the gap or stops rather than guessing, and
  the test suite holds it to that.

This is a copy of a household's private app, published under the MIT license.
Names in comments and tests are pseudonyms, and the seed data is invented.

## Run it

You need Docker.

1. Copy `.env.example` to `.env`, and set `PAYLOAD_SECRET` to a fresh random
   value (`openssl rand -hex 32`).
2. Start it:

   ```bash
   docker compose up --build
   ```

   This builds both apps, applies the database migrations, seeds the demo
   household, and serves everything on http://localhost:8080.
3. Make an enrollment link for a demo member, and open it in your browser to
   create a passkey:

   ```bash
   docker compose exec cms pnpm enroll alex@example.com
   ```

The demo household is Alex and Sam (`alex@example.com`, `sam@example.com`).
The admin panel is at http://localhost:8080/admin.

## The pieces

- `apps/cms`: Payload 3 on Next.js. The admin panel, the REST API, the
  database schema and its migrations, passkey sign-in, and the seeds.
- `apps/site`: the app members use, on TanStack Start.
- `apps/ios`: the iPhone app. It shows the site in a web view, scans barcodes
  and syncs Apple Health. See `apps/ios/README.md`.
- `packages/types`: the generated Payload types the site imports.
- `docs/adr`: the decisions behind the shape of things.

## One domain, two apps

The cms and the site are separate services on one origin. A reverse proxy
sends `/admin`, `/api` and `/_next` to the cms and everything else to the site
(`deploy/Caddyfile` does it here). The site never defines a route under
`/api`, because the proxy would send it to the cms.

Passkeys are bound to the hostname they were made on. **Set `PUBLIC_URL` in
`.env` to your real domain before anyone enrolls.** A passkey made on
`localhost` does not work on your domain, and the member has to enroll again.

To deploy, run the same compose file on a server behind TLS (or put your own
proxy in front of the two app containers with the same path split), with
`PUBLIC_URL` set to the domain.

## Your household

The seeds read a folder named by `SEED_DATA_DIR`. `apps/cms/seed-demo` is the
demo one; make your own beside it with the same three files:

- `members.json`: each member's name and email, and optionally `"role": "admin"`
  (an admin can edit the other members' targets), `macroTargets`, and the two
  sheets of `Nutrition.xlsx` that hold their day templates.
- `Nutrition.xlsx`: the food list with macros per unit, and each member's day
  templates, one sheet with the oatmeal breakfast and one without. The layout is
  described at the top of `apps/cms/src/seed/nutrition-parser.ts`, and
  `apps/cms/seed-demo/build.mjs` writes the demo one.
- `Workout Plans.xlsx`: the exercise library, the day templates and the
  programs, laid out as `apps/cms/src/seed/workouts-parser.ts` describes.

Point `SEED_DATA_DIR` at your folder (mounted into the containers), and run
`docker compose up` again. Every seed updates what is there rather than
duplicating it. Then make an enrollment link for each member.

`apps/site/src/routes/privacy.tsx` is the privacy policy the original household
published for its iPhone app. Rewrite it for yours before you publish the app.

## Develop

You need Node 22 and pnpm 10.

```bash
docker compose up -d postgres
cp apps/cms/.env.example apps/cms/.env
pnpm install
```

Set `PAYLOAD_SECRET` in `apps/cms/.env`, and add `SEED_DATA_DIR=seed-demo`.
Then, in `apps/cms`, seed the demo household and start both apps:

```bash
pnpm seed:users && pnpm seed:nutrition && pnpm seed:workouts
```

```bash
pnpm dev
```

`pnpm dev` at the repo root starts the cms on http://localhost:3001 and the
site on http://localhost:3000. `pnpm enroll <email>` in `apps/cms` prints a
sign-in link.

## Tests

In `apps/cms`, with Postgres up on `localhost:5433`:

- `pnpm test:unit`: pure functions, no database.
- `pnpm test:int`: Payload against a scratch database it drops and recreates.
- `pnpm test:e2e`: the Playwright suite, against both apps on a separate
  scratch database. It needs ports 3000 and 3001 free.

For the iPhone app, see `apps/ios/README.md`.

## CI

`.github/workflows/build-and-deploy.yml` is the original project's pipeline.
The jobs at the top (lint, typecheck, unit and integration tests) work for any
copy, and run on every pull request and every push. From the comment that says
"Replace from here down", it deploys the original install, through its own
Docker Hub account, Dokploy webhooks and a Tailscale tunnel to its database.
Those jobs are off unless the repository variable `DEPLOY_ENABLED` is `true`,
so a copy with none of their secrets stays green. Replace them with your own
deploy, and set `DEPLOY_ENABLED` to `true` in the repo's Actions variables to
turn it on. With it on, the tests run on pull requests only, because main is
then expected to take only merges of pull requests that already passed them.

## The iPhone app

Set your Apple team ID, a bundle ID you own and your domain in
`apps/ios/Config/Wellness.xcconfig`, and set `APPLE_APP_ID` in `.env` to the
team ID and bundle ID joined by a dot. The site then serves
`/.well-known/apple-app-site-association` for your app, which passkeys inside
the app need. `apps/ios/README.md` has the rest.

## License

MIT. See `LICENSE`.
