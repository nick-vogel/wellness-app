// The read-only probe. Prints Alex's `macroTargets` from `wellness_e2e` as one
// JSON line, so `gate-order` can compare the value BETWEEN Playwright
// invocations (spec AC 9).
//
// Run it the way the gate does:
//
//   DATABASE_URL=postgresql://wellness:wellness@localhost:5433/wellness_e2e \
//     pnpm exec payload run tests/e2e/gates/probe-macro-targets.ts --use-swc
//
// This is the SECOND of the two seams that bypass HTTP, and the whole reason it
// is allowed: a `tsx` orchestration process holds no passkey, so it cannot ask
// the app, and AC 9 has to inspect state between invocations rather than inside
// one. The spec's contract states three caveats, and they are repeated here
// because this is where they bite:
//
//  1. **Booting Payload runs drizzle push.** That is a no-op once the schema is
//     pushed, but a schema change makes it PROMPT. This process is spawned with
//     no TTY on stdin and the gate spawns it with a timeout, so it fails fast
//     instead of hanging a gate run forever waiting for an answer nobody is
//     there to give. It also never runs while a Playwright invocation holds the
//     database - the gate runs it strictly between invocations.
//  2. **A Local API read without `req` runs with `overrideAccess: true`.** This
//     read deliberately bypasses access control, so it is never a substitute for
//     an in-spec assertion. z-daily-view still asserts the restore itself; this
//     is the second, independent check that no leak survived the invocation.
//  3. **It therefore proves STATE, not reachability.** A value correct here can
//     still be unreachable through the app.
//
// READ ONLY. This script must never write, and it holds no baseline and takes no
// expected value: it is a reader, and `gate-order.ts` owns the comparison.
import config from '@payload-config'
import { getPayload } from 'payload'

/** The gate finds the payload line by this marker, because a Payload boot is noisy. */
const MARKER = 'PROBE_MACRO_TARGETS '

const EMAIL = 'alex@example.com'

const payload = await getPayload({ config })

const { docs } = await payload.find({
  collection: 'users',
  where: { email: { equals: EMAIL } },
  limit: 1,
  depth: 0,
  pagination: false,
})

const user = docs[0]
if (!user) {
  console.error(
    `probe-macro-targets: no user ${EMAIL} in ${process.env.DATABASE_URL ?? '(no DATABASE_URL)'}. ` +
      `The probe reads the e2e database, so point DATABASE_URL at wellness_e2e and run it only ` +
      `after an invocation has seeded it.`,
  )
  process.exit(1)
}

console.log(`${MARKER}${JSON.stringify(user.macroTargets ?? null)}`)
process.exit(0)
