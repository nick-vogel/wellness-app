import type { ReactNode } from 'react'
import { HeadContent, Outlet, Scripts, createRootRoute, redirect } from '@tanstack/react-router'

import { fetchMe } from '@/lib/auth'
import appCss from '../styles.css?url'

// Only the sign-in screen, enrollment links and the privacy policy are public;
// every other route requires a signed-in member (spec AC 4). Apple needs the
// policy reachable by anyone who opens it from the app or the App Store
// listing (wellness#58).
const PUBLIC_PATHS = ['/login', '/enroll', '/privacy']

export const Route = createRootRoute({
  beforeLoad: async ({ location }) => {
    const isPublic = PUBLIC_PATHS.some(
      (p) => location.pathname === p || location.pathname.startsWith(`${p}/`),
    )
    const me = await fetchMe()
    if (!me && !isPublic) {
      throw redirect({ to: '/login' })
    }
    return { me }
  },
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      // `viewport-fit=cover` so a standalone window paints under the notch and
      // the home indicator instead of leaving letterbox bars.
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1, viewport-fit=cover',
      },
      { name: 'robots', content: 'noindex, nofollow' },
      { name: 'theme-color', content: '#4f46e5' },
      // iOS reads none of the manifest. These three are how Safari is told the
      // same things: run without browser chrome, tint the status bar, and what
      // to call the icon on the home screen.
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
      { name: 'apple-mobile-web-app-title', content: 'Wellness' },
      { title: 'Wellness' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
      // THE FIX for "the logo doesn't show when installed". iOS never looks at
      // the manifest icons and never accepts an SVG here: with no
      // apple-touch-icon it screenshots the page and uses that. A PNG is the
      // only thing that works, which is why one is committed rather than
      // generated at build time.
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '180x180' },
      { rel: 'manifest', href: '/manifest.webmanifest' },
    ],
  }),
  component: RootLayout,
  shellComponent: RootDocument,
})

function RootLayout() {
  return <Outlet />
}

function RootDocument({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  )
}
