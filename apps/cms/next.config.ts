import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

const nextConfig: NextConfig = {
  // Build-sha stamp + crawler exclusion on every cms path (/admin, /api,
  // /_next). BUILD_SHA must exist AT BUILD TIME: headers() is evaluated
  // during `next build` and baked into the routes manifest that `next
  // start` serves - a runtime env var on the container is too late
  // (become-u lesson). CI's sha-verify asserts the live header equals
  // github.sha; X-Robots-Tag closes AC 18's noindex clause for cms paths.
  headers: async () => [
    {
      source: '/:path*',
      headers: [
        { key: 'X-Wellness-Build', value: process.env.BUILD_SHA || 'dev' },
        { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
      ],
    },
  ],
  images: {
    localPatterns: [
      {
        pathname: '/api/media/file/**',
      },
    ],
  },
  webpack: (webpackConfig) => {
    webpackConfig.resolve.extensionAlias = {
      '.cjs': ['.cts', '.cjs'],
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
    }

    return webpackConfig
  },
  turbopack: {
    root: path.resolve(dirname),
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
