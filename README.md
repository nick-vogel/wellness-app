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
   household, and serves everything on http://localhost:8080. That port and
   Postgres's (5433) listen on this machine only.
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

To deploy, run the same compose file on a server with `PUBLIC_URL` set to your
`https://` domain, and run a proxy that terminates TLS on the same server,
passing the domain to `127.0.0.1:8080`. Both published ports listen on
`127.0.0.1`, so that proxy is the only way in from outside. Keep it that way:
Docker opens a port published without an address to every network, past a
firewall such as ufw, and this Postgres has a password anyone can read here. If
your own proxy runs in Docker, you can put it on the compose network in place
of the `proxy` service, with the same path split.

## Your household

The seeds read a folder named by `SEED_DATA_DIR`. `apps/cms/seed-demo` is the
demo one; make your own beside it with the same three files:

- `members.json`: each member's name and email, and optionally `"role": "admin"`
  (an admin can edit the other members' targets), `macroTargets`, and the two
  sheets of `Nutrition.xlsx` that hold their day templates.
- `Nutrition.xlsx`: the food list with macros per unit, and each member's day
  templates, one sheet with the oatmeal breakfast and one without. The seed
  tells the two apart by a food whose name contains "protein oats", and the app
  asks about that food each day. Without those sheets there is no question.
  The layout is described at the top of `apps/cms/src/seed/nutrition-parser.ts`,
  and `apps/cms/seed-demo/build.mjs` writes the demo one.
- `Workout Plans.xlsx`: the exercise library, the day templates and the
  programs, laid out as `apps/cms/src/seed/workouts-parser.ts` describes.

Point `SEED_DATA_DIR` in `.env` at your folder (`SEED_DATA_DIR=my-home` for
`apps/cms/my-home`), and run `docker compose up --build` again, so the images
pick the folder up. Its members, foods, dinners, templates and programs are
added beside the demo ones. Then make an enrollment link for each member. To
start without the demo household, set the folder before the first start.

The app asks about one food a day, and after the demo that is the demo's
`Protein oats (48g)`. If yours has another name, switch "Other meals are
conditional on this food" off on that food in the admin and on for yours.

The seeds run on every `docker compose up`, and they only ever add. The app
remembers what each folder has delivered, so a food, target, template or
program you edited stays edited, and one you deleted or renamed does not come
back. Add a food or a dinner to a workbook, start with `--build`, and only that
is imported. The memory goes by the folder's path: an item you deleted arrives
again from another folder that lists it, or from this one after a move or rename.

To throw your edits away and import the folder again, run the seeds with
`SEED_OVERWRITE=1`:

```bash
docker compose run --rm --build -e SEED_OVERWRITE=1 setup
```

This puts everything the files list back to their values and brings back what
you deleted, and what you renamed under its old name. It leaves alone what you
added in the app, your logs and your passkeys. It is for that one command:
`docker compose up` doesn't read it, so no start overwrites anything.

`apps/site/src/routes/privacy.tsx` is the privacy policy the original household
publishes for its iPhone app. `HOUSEHOLD_MEMBERS` and `HOUSEHOLD_OPERATOR` in
`.env` put your names in it. Check the rest against what you really do, the
backups above all, before you publish the app.

## Develop

You need Docker, Node 22 (22.23.5 or later) and pnpm 10. Run every command here
from the repo root.

1. Do step 1 of "Run it", if you have not. Compose needs the `PAYLOAD_SECRET`
   in `.env` even to start Postgres alone.
2. Start Postgres, make the cms's own env file and install:

   ```bash
   docker compose up -d postgres
   cp apps/cms/.env.example apps/cms/.env
   pnpm install
   ```

3. In `apps/cms/.env`, set `PAYLOAD_SECRET` to a random value, add the line
   `SEED_DATA_DIR=seed-demo`, and change the database at the end of
   `DATABASE_URL` from `wellness` to `wellness_dev`. Dev writes its schema
   straight to the database, and on one that has had that, the migrations in
   `docker compose up` stop at a question nobody can answer.
4. Seed the demo household. This creates `wellness_dev` too:

   ```bash
   pnpm -C apps/cms seed:users && pnpm -C apps/cms seed:nutrition && pnpm -C apps/cms seed:workouts
   ```

5. Start the cms on http://localhost:3001 and the site on
   http://localhost:3000:

   ```bash
   pnpm dev
   ```

6. Make a sign-in link for a demo member:

   ```bash
   pnpm -C apps/cms enroll alex@example.com
   ```

## Tests

In `apps/cms`, with Postgres up on `localhost:5433`:

- `pnpm test:unit`: pure functions, no database.
- `pnpm test:int`: Payload against a scratch database it drops and recreates.
- `pnpm test:e2e`: the Playwright suite, against both apps on a separate
  scratch database. It needs ports 3000 and 3001 free, and its browser:
  `pnpm exec playwright install chromium`, once.
- `pnpm test:e2e:full`: the same suite in four parts at once, on free ports.
  `--parts=2` uses fewer.

For the iPhone app, see `apps/ios/README.md`.

## CI

`.github/workflows/build-and-deploy.yml` is the original project's pipeline.
The jobs at the top (lint, typecheck, unit and integration tests, and a check for
secrets and real addresses) work for any copy, and run on every pull request and every push. A pull request that changes
a file of the cms image also builds that image, with no login and no push. From
the comment that says
"Replace from here down", it deploys the original install, through its own
Docker Hub account, Dokploy webhooks and a Tailscale tunnel to its database.
Those jobs are off unless the repository variable `DEPLOY_ENABLED` is `true`,
so a copy with none of their secrets stays green. Replace them with your own
deploy, and set `DEPLOY_ENABLED` to `true` in the repo's Actions variables to
turn it on. `scripts/deploy/README.md` lists the secrets. With it on, the tests run on pull requests only, because main is
then expected to take only merges of pull requests that already passed them.

## Contributing

Run `pnpm check:private` before you push. It finds secrets, real addresses and
files that should not be public. A pull request from a fork runs the tests with
no secret, after the maintainer starts it. `AGENTS.md` has the project's rules,
and `docs/coding-standards.md` what a change is reviewed against.

## The iPhone app

Put your Apple team ID, a bundle ID you own and your domain in
`apps/ios/Config/Wellness.local.xcconfig`, which git ignores and
`Wellness.xcconfig` beside it explains, and set `APPLE_APP_ID` in `.env` to the
team ID and bundle ID joined by a dot. The site then serves
`/.well-known/apple-app-site-association` for your app, which passkeys inside
the app need. `apps/ios/README.md` has the rest.

## License

MIT. See `LICENSE`.
