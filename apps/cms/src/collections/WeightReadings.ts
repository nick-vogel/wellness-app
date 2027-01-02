import { APIError, type CollectionConfig, type Where } from 'payload'

import { idOf } from '../lib/idOf'
import { lockRow } from '../lib/lockRow'
import {
  BAD_TIME_REFUSAL,
  FUTURE_RECORDED_AT_ALLOWANCE_MS,
  MIN_WEIGHT_KG,
  SAME_TIME_REFUSAL,
  parseTimestampIso,
} from '../lib/weight'

// Per-member weight readings (wellness#53). Stored in kilograms with a
// compound unique index on (member, recordedAt, source) so #56 Apple Health
// sync can upsert without a schema migration.
//
// Privacy boundary (Alex, 2026-12-24, Option A): strictly owner-only
// everywhere, including role === 'admin' and /admin.
export const WeightReadings: CollectionConfig = {
  slug: 'weight-readings',
  admin: {
    defaultColumns: ['member', 'recordedAt', 'weightKg', 'source'],
  },
  indexes: [
    {
      fields: ['member', 'recordedAt', 'source'],
      unique: true,
    },
  ],
  access: {
    read: ({ req }) => (req.user ? { member: { equals: req.user.id } } : false),
    // Query-shaped access is not enforced on create; check owner explicitly.
    create: ({ req, data }) =>
      Boolean(req.user) && String(idOf(data?.member)) === String(req.user!.id),
    // An Apple Health reading is read-only for everyone, admin role and
    // /admin included (wellness#56). Only the ingest updates one, when the
    // phone re-sends a sample: req.context is server-only, since Payload
    // starts every REST and GraphQL request with an empty context.
    update: ({ req }): Where | false =>
      req.user
        ? {
            and: [
              { member: { equals: req.user.id } },
              {
                source: {
                  equals: req.context?.weightIngest === true ? 'apple-health' : 'manual',
                },
              },
            ],
          }
        : false,
    delete: ({ req }) => (req.user ? { member: { equals: req.user.id } } : false),
  },
  hooks: {
    // Payload 3.97.0 reads the row and removes its open-edit document before it
    // writes. A writer that takes the row any later can deadlock with another,
    // and one that loses to a delete fails with a TypeError.
    beforeOperation: [
      async ({ args, operation, req }) => {
        if ((operation !== 'update' && operation !== 'delete') || !req.transactionID) return
        // Payload answers an id no row can have. Here it would fail the query.
        const rowId = Number((args as { id?: number | string }).id)
        if (Number.isInteger(rowId) && Math.abs(rowId) < 2 ** 31) {
          await lockRow(req, 'weight_readings', rowId)
        }
      },
    ],
    afterDelete: [
      async ({ doc, req }) => {
        // A member deleting their own Apple Health reading (in /admin or over
        // REST) is remembered so the next sync skips that sample (wellness#56).
        // A system-level delete has no req.user and is not a member's choice.
        // Passing req keeps the record inside the delete's transaction.
        if (doc.source !== 'apple-health' || !req.user) return
        const member = idOf(doc.member)
        const already = await req.payload.find({
          collection: 'weight-reading-deletions',
          where: {
            and: [{ member: { equals: member } }, { recordedAt: { equals: doc.recordedAt } }],
          },
          limit: 1,
          pagination: false,
          depth: 0,
          req,
          overrideAccess: false,
        })
        if (already.docs.length > 0) return
        await req.payload.create({
          collection: 'weight-reading-deletions',
          data: { member: member as number, recordedAt: doc.recordedAt },
          depth: 0,
          req,
          overrideAccess: false,
          context: { recordWeightDeletion: true },
        })
      },
    ],
    beforeChange: [
      async ({ data, originalDoc, req }) => {
        if (!data) return data
        // Prevent an owner from reassigning their row to the other member on update.
        if (req.user) data.member = originalDoc?.member ?? req.user.id
        return data
      },
    ],
    beforeValidate: [
      async ({ data, operation, originalDoc, req }) => {
        if (!data) return data

        // A hook, not field access: failed field access drops the value
        // silently, and hooks run for every caller, overrideAccess included.
        if (
          operation === 'update' &&
          data.source !== undefined &&
          data.source !== originalDoc?.source
        ) {
          throw new APIError("A reading's source can't be changed.", 403)
        }

        const { weightKg } = data
        if (weightKg !== undefined && (typeof weightKg !== 'number' || !Number.isFinite(weightKg) || weightKg <= 0)) {
          throw new APIError('weightKg must be a positive finite number.', 400)
        }

        if (data.recordedAt !== undefined) {
          const recordedAt = parseTimestampIso(data.recordedAt)
          if (!recordedAt) {
            throw new APIError(BAD_TIME_REFUSAL, 400)
          }
          data.recordedAt = recordedAt

          if (new Date(recordedAt).getTime() > Date.now() + FUTURE_RECORDED_AT_ALLOWANCE_MS) {
            throw new APIError(
              'Weight readings cannot be dated in the future. Choose a current or earlier date and time.',
              400,
            )
          }
        }

        const { recordedAt, source } = data
        const member = idOf(data.member) ?? idOf(originalDoc?.member)
        if (member == null || !recordedAt || !source) return data
        // A row that keeps its identity is already the only one with it. Payload
        // duplicates a row as a create with originalDoc set, so that still looks.
        // Both times are ISO text: parsed above, and as Payload 3.97.0 reads the
        // column.
        if (
          operation === 'update' &&
          String(member) === String(idOf(originalDoc?.member)) &&
          recordedAt === originalDoc?.recordedAt &&
          source === originalDoc?.source
        ) {
          return data
        }

        const existing = await req.payload.find({
          collection: 'weight-readings',
          where: {
            and: [
              { member: { equals: member } },
              { recordedAt: { equals: recordedAt } },
              { source: { equals: source } },
              ...(originalDoc?.id ? [{ id: { not_equals: originalDoc.id } }] : []),
            ],
          },
          limit: 1,
          pagination: false,
          depth: 0,
          req,
          // Keep authenticated duplicate checks scoped to the caller's own rows
          // so probing another member's timestamp cannot leak existence.
          overrideAccess: !req.user,
        })
        if (existing.docs.length > 0) {
          throw new APIError(SAME_TIME_REFUSAL, 400)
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
    },
    {
      name: 'recordedAt',
      type: 'date',
      required: true,
      index: true,
      admin: {
        date: {
          pickerAppearance: 'dayAndTime',
        },
      },
    },
    {
      name: 'weightKg',
      type: 'number',
      required: true,
      min: MIN_WEIGHT_KG,
      label: 'Weight (kg)',
    },
    {
      name: 'source',
      type: 'select',
      required: true,
      defaultValue: 'manual',
      options: [
        { label: 'Manual', value: 'manual' },
        { label: 'Apple Health', value: 'apple-health' },
      ],
    },
  ],
}
