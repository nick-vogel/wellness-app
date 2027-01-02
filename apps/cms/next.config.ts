import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

// Set by scripts/e2e-parts.mjs alone: the folder of the one build that all its
// parts serve. It is apart from `.next`, which a dev server may be using.
const e2eBuild = process.env.E2E_CMS_BUILD

const nextConfig: NextConfig = {
  ...(e2eBuild
    ? {
        distDir: `.next-e2e/${e2eBuild}`,
        // `pnpm typecheck` and CI check the types.
        typescript: { ignoreBuildErrors: true, tsconfigPath: `.next-e2e/${e2eBuild}.tsconfig.json` },
      }
    : {}),
  // Build-sha stamp + crawler exclusion on every cms path (/admin, /api,
  // /_next). BUILD_SHA must exist AT BUILD TIME: headers() is evaluated
  // during `next build` and baked into the routes manifest that `next
  // start` serves - a runtime env var on the container is too late. The deploy
  // checks that the live header equals github.sha. X-Robots-Tag keeps crawlers
  // off the cms paths.
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Wellness-Build', value: process.env.BUILD_SHA || 'dev' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ],
    },
  ],
  turbopack: {
    root: path.resolve(dirname),
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
