import { getSafeRedirect } from 'payload/shared'

/** The page a signed-out admin visitor asked for, from the login page's query. */
export const pathAfterSignIn = (search: string): string =>
  getSafeRedirect({
    redirectTo: new URLSearchParams(search).get('redirect') ?? '/admin',
    fallbackTo: '/admin',
  })
