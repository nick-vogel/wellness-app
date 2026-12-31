import { type CollectionConfig } from 'payload'

import { isDateString } from '../lib/day'

const idOf = (value: unknown): string | number | undefined => {
  if (value && typeof value === 'object' && 'id' in value) {
    return (value as { id: string | number }).id
  }
  return value as string | number | undefined
}

// The ONE stamp signal (single branch, no second flag): regeneration passes
// { dinner, gateAnswer, generated: true }; the reset path passes
// { dinner: null, gateAnswer: null, generated: false }. Callers delete the
// context flag right after the operation - createLocalReq merges context back
// onto the caller's req, so a leftover flag would leak into later operations.
export type SetMemberDayStamp = {
  dinner: string | number | null
  gateAnswer: 'yes' | 'no' | null
  generated: boolean
}

// ONE record per (member, date) holding THIS member's daily answers: dinner
// and the gate answer are individual facts (the 2026-07-10 lesson: a shared
// answer let one member's honest gate answer regenerate the other's day).
// The other member's record is readable (suggestion + household transparency)
// but never writable.
export const MemberDays: CollectionConfig = {
  slug: 'member-days',
  admin: {
    useAsTitle: 'date',
    defaultColumns: ['member', 'date', 'dinner', 'gateAnswer'],
  },
  indexes: [
    {
      fields: ['member', 'date'],
      unique: true,
    },
  ],
  access: {
    // Reads are household-shared: the dinner suggestion needs the other
    // member's record, and the household runs on shared transparency.
    read: ({ req }) => Boolean(req.user),
    // Query-shaped access is only ENFORCED on update/delete; on create a
    // returned Where object is merely truthy and never filters data - so
    // create is an explicit boolean check. String-normalized: REST and admin
    // creates can carry the relationship id as a string while the Local API
    // passes numbers. Reject, not rewrite.
    create: ({ req, data }) =>
      Boolean(req.user) && String(idOf(data?.member)) === String(req.user!.id),
    update: ({ req }) => (req.user ? { member: { equals: req.user.id } } : false),
    // Day records are never deleted; answer history is retention.
    delete: () => false,
  },
  hooks: {
    beforeChange: [
      // Two pins on every write:
      // 1. `member` is forced to the caller - without this, an owner could
      //    PATCH their own row's member field onto the other member and
      //    break the per-member isolation this collection exists for.
      //    (Seeds and migrations run without req.user and bypass hooks or
      //    keep their own member values - the pin only applies to
      //    authenticated writes.)
      // 2. `generatedFor` is pinned to the stored value unless the
      //    setMemberDayStamp context signal carries a replacement: Payload's
      //    field-level beforeValidate backfills omitted fields from
      //    originalDoc BEFORE this hook runs, so data.generatedFor can be a
      //    stale clone indistinguishable from a deliberate client write -
      //    therefore only the out-of-band signal can ever change the stamp.
      async ({ data, originalDoc, req }) => {
        if (!data) return data
        if (req.user) {
          data.member = req.user.id
        }
        const stamp = (req.context as { setMemberDayStamp?: SetMemberDayStamp } | undefined)
          ?.setMemberDayStamp
        if (stamp) {
          data.generatedFor = stamp
        } else {
          data.generatedFor = originalDoc?.generatedFor ?? { generated: false }
        }
        return data
      },
    ],
  },
  fields: [
    {
      name: 'member',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
      admin: {
        description: 'Whose day this is. Answers on this record affect only this member.',
      },
    },
    {
      // YYYY-MM-DD in the household timezone (lib/day.ts), one record per
      // member per day.
      name: 'date',
      type: 'text',
      required: true,
      index: true,
      validate: (value: unknown) => isDateString(value) || 'Must be a YYYY-MM-DD date string.',
      admin: {
        description: 'Day in the household timezone (YYYY-MM-DD).',
      },
    },
    {
      name: 'dinner',
      type: 'relationship',
      relationTo: 'dinners',
      label: 'Dinner',
      admin: {
        description: "This member's dinner pick for the day. Null until they answer.",
      },
    },
    {
      // Null until answered; the daily flow only asks when a gating food
      // exists (without-gate is the canonical default otherwise).
      name: 'gateAnswer',
      type: 'radio',
      label: 'Gating food answer',
      options: [
        { label: 'Yes', value: 'yes' },
        { label: 'No', value: 'no' },
      ],
      admin: {
        description:
          "This member's own answer to the gating-food question. Never shared between members.",
      },
    },
    {
      // Stored for #61's target suggestion, which skips half-logged days. Set
      // by the member through POST /daily/answers; POST /daily/reset clears it.
      name: 'loggedComplete',
      type: 'checkbox',
      label: 'Done for today',
      defaultValue: false,
      admin: {
        description: 'The member marked this day as completely logged.',
      },
    },
    {
      // Which (dinner, gate) this member's check-off rows were last generated
      // for. Written only via the setMemberDayStamp context signal. Hidden -
      // pure bookkeeping, not an admin surface.
      name: 'generatedFor',
      type: 'group',
      admin: {
        hidden: true,
      },
      fields: [
        {
          name: 'dinner',
          type: 'relationship',
          relationTo: 'dinners',
        },
        {
          name: 'gateAnswer',
          type: 'radio',
          options: [
            { label: 'Yes', value: 'yes' },
            { label: 'No', value: 'no' },
          ],
        },
        {
          name: 'generated',
          type: 'checkbox',
          defaultValue: false,
        },
      ],
    },
  ],
}
