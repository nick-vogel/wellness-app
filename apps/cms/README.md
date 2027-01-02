# The cms

Payload 3 on Next.js, with Postgres. It holds the data and the admin panel, and
serves the API that the site (`apps/site`) and the iPhone app (`apps/ios`) call.
The README at the repo root says how to run it.

- **Sign-in** is by passkey only (`src/lib/auth`). There is no password and no
  sign-up page: a seed creates each member, and `pnpm enroll <email>` prints a
  one-time link to enroll a passkey.
- **`src/collections` and `src/globals`** are the data model, and
  **`src/endpoints`** the routes beside Payload's own REST API.
- **`src/seed`** reads the household's workbooks from `SEED_DATA_DIR`.
  `seed-demo` is an invented household, which `pnpm build:demo-data` rewrites.
- **`src/components` and `src/views`** are the admin panel's own screens. After
  you add one, run `pnpm generate:importmap`.

## Changing the schema

In dev, Payload pushes the schema to the database as you edit it. Production
takes committed migrations only. After a change to a collection:

1. Run `pnpm generate:types`. It also copies the types to `packages/types`, for
   the site.
2. Run `pnpm migrate:create <name>`, read the SQL it wrote in `src/migrations`,
   and commit it. `pnpm payload migrate` applies what is pending.

## Tests

`pnpm test:unit` needs nothing running. `pnpm test:int` needs Postgres on
`localhost:5433`. It runs up to four files at once, each worker on a database
that the run makes and drops, so two checkouts can run it at the same time.
`pnpm test:e2e` runs the browser suite against both apps, on a database of its
own. `pnpm test:e2e:full` runs all of it in four parts at once, each with its own
database and free ports; `--parts=2` uses fewer.
