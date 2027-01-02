import { memberChanges, type SeedMember } from './seed-data'
import { SeedItems, type SeedRun } from './seed-run'

/**
 * A member's account: by email, or by the record when the household changed
 * the email in the admin, so it never gets a second account under the old one.
 */
export const findMember = async (run: SeedRun, email: string) => {
  const byEmail = await run.payload.find({
    collection: 'users',
    where: { email: { equals: email } },
    limit: 1,
    depth: 0,
  })
  const recorded = run.idOf('users', email)
  if (byEmail.docs.length > 0 || recorded === undefined) return byEmail.docs[0]
  const byId = await run.payload.find({
    collection: 'users',
    where: { id: { equals: recorded } },
    limit: 1,
    depth: 0,
  })
  return byId.docs[0]
}

export const importMembers = async (run: SeedRun, members: SeedMember[]): Promise<string[]> => {
  const { payload } = run
  const byEmail = new Map(members.map((member) => [member.email, member]))
  const accounts = new SeedItems(run, 'users', {
    find: async (email) => (await findMember(run, email))?.id,
    // System-level create on purpose: the collection's create access is
    // closed to everyone (invite-only); seeding is the only account source.
    create: async (email) => {
      const { name, role } = byEmail.get(email)!
      const created = await payload.create({
        collection: 'users',
        data: { name, email, ...(role ? { role } : {}) },
      })
      return created.id
    },
    overwrite: async (email, id) => {
      const current = await payload.findByID({ collection: 'users', id, depth: 0 })
      const changes = memberChanges(current, byEmail.get(email)!)
      if (Object.keys(changes).length === 0) return false
      await payload.update({ collection: 'users', id, data: changes })
      return true
    },
  })
  for (const email of byEmail.keys()) await accounts.import(email)
  await run.save()
  return [
    ...accounts.summary('accounts'),
    ...members.map((member) => `  ${member.email} (id ${accounts.id(member.email) ?? 'none'})`),
  ]
}
