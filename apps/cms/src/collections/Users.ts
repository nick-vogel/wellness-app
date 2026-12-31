import { baseSessionsField, type CollectionConfig } from 'payload'

import { passkeyEndpoints } from '../lib/auth/endpoints'
import { passkeyStrategy } from '../lib/auth/strategy'

// The household's member accounts, created only by seed:users from the members
// file: invite-only is permanent, so create/delete are closed for everyone.
export const Users: CollectionConfig = {
  slug: 'users',
  admin: {
    useAsTitle: 'email',
  },
  endpoints: passkeyEndpoints,
  hooks: {
    beforeChange: [
      async ({ data, operation }) => {
        if (operation === 'update' && data) delete data.syncToken
        return data
      },
    ],
  },
  auth: {
    disableLocalStrategy: true,
    useSessions: true,
    // 60 days: doubles the 30-day AC floor; renewal is one passkey tap.
    tokenExpiration: 5184000,
    strategies: [passkeyStrategy],
  },
  access: {
    create: () => false,
    read: ({ req }) => Boolean(req.user),
    // Own row, or an admin: Alex runs the backend for the household, so an
    // admin can manage the other member's targets. Field-level access below
    // keeps `role` out of non-admin hands and the sign-in credentials
    // (`passkeys`, `enrollment`) out of the other member's.
    update: ({ req, id }) =>
      Boolean(req.user && (req.user.role === 'admin' || String(req.user.id) === String(id))),
    delete: () => false,
  },
  fields: [
    // With disableLocalStrategy Payload adds NO auth base fields, even when
    // useSessions is true - the sessions array must be added explicitly
    // (payload exports it for this). The strategy and session helpers
    // depend on it.
    baseSessionsField,
    {
      name: 'name',
      type: 'text',
      required: true,
    },
    {
      name: 'email',
      type: 'email',
      required: true,
      unique: true,
      index: true,
    },
    {
      // 'admin' widens update access to BOTH members' rows (see access above);
      // 'member' (and a null on pre-existing rows) stays own-row only. Only an
      // admin can change roles, so a member cannot promote themselves; the
      // first admin is set by the migration, since no admin exists before it.
      name: 'role',
      type: 'select',
      options: ['admin', 'member'],
      defaultValue: 'member',
      access: {
        update: ({ req }) => req.user?.role === 'admin',
      },
    },
    {
      name: 'passkeys',
      type: 'array',
      access: {
        update: ({ req, id }) => Boolean(req.user && String(req.user.id) === String(id)),
      },
      fields: [
        { name: 'credentialId', type: 'text', required: true, unique: true, index: true },
        // base64url-encoded COSE public key
        { name: 'publicKey', type: 'text', required: true },
        { name: 'counter', type: 'number', required: true, defaultValue: 0 },
        { name: 'transports', type: 'json' },
        { name: 'deviceName', type: 'text' },
        { name: 'createdAt', type: 'date' },
      ],
    },
    {
      // Per-member macro targets (spec AC 5). Fiber has no target. The `carbs`
      // target is a NET-carb target (2026-07-16): every comparison against it
      // (daily deltas/remaining, template totals) reads net carbs, so the
      // label says so; the field keeps its name for API stability.
      name: 'macroTargets',
      type: 'group',
      fields: [
        { name: 'calories', type: 'number', min: 0 },
        { name: 'protein', type: 'number', min: 0 },
        { name: 'carbs', type: 'number', min: 0, label: 'Net carbs' },
        { name: 'fat', type: 'number', min: 0 },
      ],
    },
    {
      // What the day tracks for this member (wellness#50). Not required, and
      // code reads anything but 'calories' as macros (lib/calorieLog.ts), so a
      // row written before the field existed keeps today's day. Collection
      // update access applies, so an admin flips the other member's here.
      name: 'trackingMode',
      type: 'select',
      label: 'What to track',
      defaultValue: 'macros',
      options: [
        { label: 'Calories plus macros', value: 'macros' },
        { label: 'Calories only', value: 'calories' },
      ],
    },
    {
      name: 'weightTrackerEnabled',
      type: 'checkbox',
      label: 'Weight tracker',
      defaultValue: false,
    },
    {
      // One-time enrollment link state (token stored as a SHA-256 hash,
      // never plaintext). admin.hidden only: top-level `hidden: true` would
      // strip the group from ALL APIs including the Local API, and the
      // enroll endpoints must query and clear tokenHash through it. Only
      // system-level Local API calls write it: they skip field access.
      name: 'enrollment',
      type: 'group',
      admin: {
        hidden: true,
      },
      access: {
        update: () => false,
      },
      fields: [
        { name: 'tokenHash', type: 'text', index: true },
        { name: 'tokenExpiresAt', type: 'date' },
      ],
    },
    {
      // Apple Health sync token (wellness#56). Only the server writes it, with
      // column-scoped SQL in the health-sync endpoints. A failed field access
      // drops the value silently, so a client PATCH carrying syncToken, admin
      // role included, changes nothing.
      name: 'syncToken',
      type: 'group',
      admin: {
        hidden: true,
      },
      access: {
        create: () => false,
        update: () => false,
      },
      fields: [
        {
          name: 'tokenHash',
          type: 'text',
          index: true,
          access: {
            read: () => false,
          },
        },
        { name: 'createdAt', type: 'date' },
        { name: 'lastSyncedAt', type: 'date' },
      ],
    },
  ],
}
