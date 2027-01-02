import { createServerFn } from '@tanstack/react-start'
import { privacyHousehold } from '@wellness/privacy-household'

/** Read on the server, because the browser has none of its settings. */
export const fetchPrivacyHousehold = createServerFn({ method: 'GET' }).handler(async () =>
  privacyHousehold(process.env),
)
