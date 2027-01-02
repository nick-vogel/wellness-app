import {
  commitTransaction,
  initTransaction,
  killTransaction,
  type PayloadRequest,
  type RequiredDataFromCollectionSlug,
} from 'payload'

import type { User } from '@/payload-types'
import { lockMembers } from '../lockRow'

/**
 * Updates the member's row from the row as it is now, and holds it from that
 * read to the commit. A write replaces the whole `sessions` or `passkeys`
 * array, so one built from an earlier read drops what another device saved
 * since. `change` returns null to write nothing, and the result says whether
 * it wrote.
 *
 * It goes through payload.update, never payload.db.updateOne: on the postgres
 * adapter that one deletes every array its data leaves out.
 */
export const changeMember = async (
  req: PayloadRequest,
  id: User['id'],
  change: (current: User) => Partial<RequiredDataFromCollectionSlug<'users'>> | null,
  { overrideAccess = true }: { overrideAccess?: boolean } = {},
): Promise<boolean> => {
  const ownsTransaction = await initTransaction(req)
  try {
    await lockMembers(req, id)
    const current = await req.payload.findByID({
      collection: 'users',
      id,
      depth: 0,
      req,
      overrideAccess,
      showHiddenFields: true,
    })
    const data = change(current)
    if (data) {
      await req.payload.update({ collection: 'users', id, data, depth: 0, req, overrideAccess })
    }
    if (ownsTransaction) await commitTransaction(req)
    return Boolean(data)
  } catch (error) {
    if (ownsTransaction) await killTransaction(req)
    throw error
  }
}
