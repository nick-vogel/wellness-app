import type { CollectionConfig } from 'payload'

import { idOf } from '../lib/idOf'

const ownRows = ({ req }: { req: { user?: { id: string | number } | null } }) =>
  req.user ? { member: { equals: req.user.id } } : false

// An Apple Health reading its owner deleted (wellness#56), so a later sync of
// the same sample does not bring it back. Written only by the afterDelete
// hook on weight-readings: Payload starts every REST and GraphQL request with
// an empty req.context, so no client can set the flag create checks. The
// owner deleting a record un-deletes the reading for the next sync.
export const WeightReadingDeletions: CollectionConfig = {
  slug: 'weight-reading-deletions',
  admin: {
    hidden: true,
  },
  indexes: [
    {
      fields: ['member', 'recordedAt'],
      unique: true,
    },
  ],
  access: {
    read: ownRows,
    create: ({ req, data }) =>
      req.context?.recordWeightDeletion === true &&
      Boolean(req.user) &&
      String(idOf(data?.member)) === String(req.user!.id),
    update: () => false,
    delete: ownRows,
  },
  fields: [
    {
      name: 'member',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      name: 'recordedAt',
      type: 'date',
      required: true,
    },
  ],
}
