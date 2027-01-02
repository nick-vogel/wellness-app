import type { PayloadRequest } from 'payload'

/**
 * The household's time zone. A hook passes `overrideAccess: true`: it also runs
 * for a write with no user, which the settings' read rule refuses.
 */
export const householdTz = async (
  req: PayloadRequest,
  { overrideAccess = false }: { overrideAccess?: boolean } = {},
): Promise<string> => {
  const settings = await req.payload.findGlobal({
    slug: 'household-settings',
    depth: 0,
    req,
    overrideAccess,
  })
  return settings.timezone
}
