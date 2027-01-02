import { defineConfig, loadEnv } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { nitro } from 'nitro/vite'

// Every response is stamped with the git sha of the build that produced it;
// CI's post-deploy sha-verify asserts the live origin returns github.sha, so
// a silently-stale container fails the deploy loudly.
// BUILD_SHA must be in the environment of THIS build step - the routeRules
// freeze at vite build time, before the runtime-only image copies .output.
const buildSha = process.env.BUILD_SHA || 'dev'

// Set by apps/cms/scripts/e2e-parts.mjs alone, which runs several dev servers in
// this folder at once: a shared cache would be rewritten under the others.
const e2eCache = process.env.E2E_PART ? `node_modules/.e2e/${process.env.E2E_PART}` : undefined

const config = defineConfig(({ mode }) => {
  // Expose every var from apps/site/.env to process.env for SSR / server
  // routes (Vite only auto-exposes VITE_-prefixed vars to import.meta.env).
  // PAYLOAD_URL rides this in dev.
  const env = loadEnv(mode, process.cwd(), '')
  for (const key of Object.keys(env)) {
    if (process.env[key] === undefined) process.env[key] = env[key]
  }

  return {
    ...(e2eCache ? { cacheDir: `${e2eCache}/vite` } : {}),
    // The cms origin the BROWSER bundle fetches in dev, from CMS_PORT (#29).
    // Vite only exposes VITE_-prefixed vars to import.meta.env, and the e2e
    // suite sets the port rather than the URL, so it is built here. Prod is
    // same-origin and never reads it (see apps/site/src/lib/api.ts).
    define: {
      'import.meta.env.VITE_CMS_URL': JSON.stringify(
        process.env.VITE_CMS_URL || `http://localhost:${process.env.CMS_PORT || 3001}`,
      ),
    },
    resolve: { tsconfigPaths: true },
    plugins: [
      nitro({
        ...(e2eCache ? { buildDir: `${e2eCache}/nitro` } : {}),
        // Traefik doesn't compress by default and nothing sits in front of
        // this origin; pre-compress static assets at build time.
        compressPublicAssets: { brotli: true, gzip: true },
        routeRules: {
          // no-store on pages: a private two-user app whose day state
          // changes constantly. X-Robots-Tag everywhere: the invite-only
          // URL must never be crawled (spec AC 18).
          '/**': {
            headers: {
              'Cache-Control': 'no-store',
              'X-Wellness-Build': buildSha,
              'X-Robots-Tag': 'noindex, nofollow',
            },
          },
          '/assets/**': {
            headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
          },
          '/favicon.ico': { headers: { 'Cache-Control': 'public, max-age=86400' } },
        },
      }),
      tailwindcss(),
      tanstackStart(),
      viteReact(),
    ],
  }
})

export default config
