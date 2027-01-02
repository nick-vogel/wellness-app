// Creates the household's member accounts, with no passkeys, from members.json
// (seed-data.ts says which folder). Run via `pnpm --filter @wellness/cms
// seed:users`. A rerun adds new members and changes no account that exists;
// SEED_OVERWRITE=1 puts names and roles back to the file's, and never touches
// passkeys or sessions. Top-level await, so `payload run` waits for the async
// work.
import { getPayload } from 'payload'
import config from '@payload-config'

import { importMembers } from './import-members'
import {
  describeSeedDataDir,
  loadMembers,
  OVERWRITE_NOTICE,
  resolveSeedDataDir,
  seedOverwrites,
  seedSource,
} from './seed-data'
import { oneSeedAtATime, startSeedRun } from './seed-run'

const dataDir = resolveSeedDataDir()
const { members, file } = loadMembers(dataDir)
const overwrite = seedOverwrites()
console.log(`seed data: ${describeSeedDataDir(dataDir)}, members from ${file}`)
if (overwrite) console.log(OVERWRITE_NOTICE)

const payload = await getPayload({ config })
const summary = await oneSeedAtATime(payload, async () =>
  importMembers(await startSeedRun(payload, seedSource(dataDir), overwrite), members),
)
summary.forEach((line) => console.log(line))
process.exit(0)
