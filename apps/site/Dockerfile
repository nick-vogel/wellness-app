# Runtime-only image for the TanStack Start site.
#
# The build (`pnpm --filter @wellness/site build`) runs OUTSIDE this image
# (CI runner or local shell) with BUILD_SHA in the environment - the
# X-Wellness-Build header and routeRules freeze at vite build time. This
# Dockerfile just copies the resulting self-contained Nitro output.
#
# Build context: monorepo root.
#   docker build -f apps/site/Dockerfile -t wellness-site .
#
# Expects apps/site/.output/ to exist in the context. The companion
# Dockerfile.dockerignore overrides the root .dockerignore so .output is
# not stripped.

# syntax=docker/dockerfile:1.7

# Same Node floor as the cms image: Payload 3.97.0 requires ^22.23.5,
# and 22.24.0 is the December 2026 security release.
FROM node:22.24.0-alpine
RUN apk add --no-cache libc6-compat
WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

# Non-root at runtime; the Nitro output is read-only (no uploads, no cache
# writes on this app).
COPY --chown=node:node apps/site/.output ./.output
USER node

EXPOSE 3000

# Hit a static asset that's always present (favicon serves straight from
# .output/public - no SSR, no cms, no DB). Probing `/` would SSR on every
# probe and crash-loop the orchestrator when the cms is slow.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/favicon.ico" >/dev/null 2>&1 || exit 1

# Required env at runtime: PAYLOAD_URL (internal cms URL).
CMD ["node", ".output/server/index.mjs"]
