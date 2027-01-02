import { getPayload } from 'payload'
import config from '@/payload.config'
import { todayInHousehold } from '@/lib/day'
import type { CheckOff, User } from '@/payload-types'

/** The endpoints' today: the household zone, which is not always the machine's. */
export const today = () => todayInHousehold('America/New_York')

export const setChecked = async (user: User, rowId: number, checked = true) => {
  const payload = await getPayload({ config })
  return payload.update({
    collection: 'check-offs',
    id: rowId,
    data: { checked },
    user,
    overrideAccess: false,
  })
}

/** The member's stored rows for today, in the order they were added. */
export const rowsToday = async (member: User): Promise<CheckOff[]> => {
  const payload = await getPayload({ config })
  const found = await payload.find({
    collection: 'check-offs',
    where: { and: [{ member: { equals: member.id } }, { date: { equals: today() } }] },
    sort: 'id',
    depth: 0,
    limit: 100,
  })
  return found.docs
}

/**
 * Returns the re-read user, and the caller must use it: a request carries the
 * user object the test passes, so the old one would still be in the old mode.
 */
export const setMode = async (user: User, trackingMode: 'macros' | 'calories'): Promise<User> => {
  const payload = await getPayload({ config })
  await payload.update({ collection: 'users', id: user.id, data: { trackingMode } })
  return payload.findByID({ collection: 'users', id: user.id, depth: 0 })
}
