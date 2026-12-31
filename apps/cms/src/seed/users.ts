// One-time seed: creates the household's member accounts, with no passkeys,
// from members.json (seed-data.ts says which file). Run via
// `pnpm --filter @wellness/cms seed:users`. Idempotent: an existing account
// gets only a changed name or role (memberChanges), never its passkeys,
// sessions or targets. Top-level await, so `payload run` waits for the async
// work.
import { getPayload } from 'payload'
import config from '@payload-config'

import { describeSeedDataDir, loadMembers, memberChanges, resolveSeedDataDir } from './seed-data'

const dataDir = resolveSeedDataDir()
const { members, file } = loadMembers(dataDir)
console.log(`seed data: ${describeSeedDataDir(dataDir)}, members from ${file}`)

const payload = await getPayload({ config })

for (const member of members) {
  const existing = await payload.find({
    collection: 'users',
    where: { email: { equals: member.email } },
    limit: 1,
  })
  if (existing.docs.length > 0) {
    const current = existing.docs[0]
    const changes = memberChanges(current, member)
    if (Object.keys(changes).length > 0) {
      await payload.update({ collection: 'users', id: current.id, data: changes })
      console.log(`updated ${Object.keys(changes).join(', ')}: ${member.email} (id ${current.id})`)
    } else {
      console.log(`already exists: ${member.email} (id ${current.id})`)
    }
    continue
  }
  // System-level create on purpose: the collection's create access is
  // closed to everyone (invite-only); seeding is the only account source.
  const created = await payload.create({
    collection: 'users',
    data: { name: member.name, email: member.email, ...(member.role ? { role: member.role } : {}) },
  })
  console.log(`created: ${created.email} (id ${created.id})`)
}

const all = await payload.find({ collection: 'users', limit: 10 })
console.log(`total users: ${all.totalDocs}`)
process.exit(0)
