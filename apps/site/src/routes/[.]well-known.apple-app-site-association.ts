import { createFileRoute } from '@tanstack/react-router'

import { appleAppIds } from '@wellness/apple-app'

// Links the iPhone app to this domain, so passkeys work inside its web view
// (ADR 0003). Apple fixes the path. A route and not a file in public/, because
// the server labels a file with no extension text/plain, and a routeRules
// header does not override that.
export const Route = createFileRoute('/.well-known/apple-app-site-association')({
  server: {
    handlers: {
      GET: () => Response.json({ webcredentials: { apps: appleAppIds() } }),
    },
  },
})
