import type { GlobalConfig } from 'payload'
import { defaultTimezones } from 'payload/shared'

// One household timezone defines the calendar day everywhere (daily view,
// rollover, check-off dates) - spec constraint. It lives here, not in an env
// var, so either member can change it in the admin. Device clocks are never
// used for day boundaries; every date string comes from lib/day.ts reading
// this value server-side.
export const HouseholdSettings: GlobalConfig = {
  slug: 'household-settings',
  access: {
    read: ({ req }) => Boolean(req.user),
    update: ({ req }) => Boolean(req.user),
  },
  fields: [
    {
      name: 'timezone',
      type: 'select',
      required: true,
      defaultValue: 'America/New_York',
      // Payload's own maintained IANA list (the same set admin.timezones
      // defaults to); there is no standalone timezone field type.
      options: defaultTimezones,
      admin: {
        description:
          'Defines "today" for the daily view and the midnight check-off rollover, for both members on every device.',
      },
    },
  ],
}
