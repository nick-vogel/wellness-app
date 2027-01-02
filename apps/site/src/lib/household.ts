import { createServerFn } from '@tanstack/react-start'
import { getRequestHeader } from '@tanstack/react-start/server'
import { todayInHousehold } from '@wellness/day'

import { payloadFetch } from '@/lib/payload'

/**
 * Today's YYYY-MM-DD in the household's time zone, worked out on the server, or
 * null when the cms can't say. Ask again with each load of dated rows: the app
 * can stay open past midnight.
 */
export const fetchHouseholdToday = createServerFn({ method: 'GET' }).handler(
  async (): Promise<string | null> => {
    const cookie = getRequestHeader('cookie')
    if (!cookie) return null
    try {
      const { timezone } = await payloadFetch<{ timezone?: string | null }>(
        '/api/globals/household-settings',
        // Payload reads a cookie with no Origin as signed out (see getMe).
        {
          headers: {
            Cookie: cookie,
            Origin: process.env.PUBLIC_SITE_URL || 'http://localhost:3000',
          },
        },
      )
      return todayInHousehold(timezone ?? 'America/New_York')
    } catch {
      return null
    }
  },
)
