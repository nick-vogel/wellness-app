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
    // A public page opens whatever the cms answers: sign-in is the way back.
    const me = await fetchMe().catch((error: unknown) => {
      if (isPublic) return null
      throw error
    })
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
      // Safari's own form of what the manifest says: run without browser chrome,
      // tint the status bar, and what to call the icon on the home screen.
      { name: 'apple-mobile-web-app-capable', content: 'yes' },
      { name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
      { name: 'apple-mobile-web-app-title', content: 'Wellness' },
      { title: 'Wellness' },
    ],
    links: [
      { rel: 'stylesheet', href: appCss },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
      { rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
      // iOS takes this icon over the manifest's, and it has to be a PNG: an SVG
      // is not accepted here.
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png', sizes: '180x180' },
      { rel: 'manifest', href: '/manifest.webmanifest' },
    ],
  }),
  component: RootLayout,
  errorComponent: LoadError,
  shellComponent: RootDocument,
})

function RootLayout() {
  return <Outlet />
}

function LoadError() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <h1 className="text-3xl font-bold text-indigo-900">Wellness</h1>
      <p role="alert" className="max-w-xs text-center text-sm text-gray-600">
        Wellness could not load this page. Try again in a moment.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="min-h-12 w-full max-w-xs rounded-lg bg-indigo-600 px-6 py-3 text-base font-medium text-white"
      >
        Try again
      </button>
    </main>
  )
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
