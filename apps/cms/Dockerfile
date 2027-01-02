# Build context: monorepo root.
#   docker build -f apps/cms/Dockerfile -t wellness-cms .
#
# Multi-stage build for the Payload CMS app. No Next standalone output
# (Payload 3 + monorepo symlinks have rough edges with it); ship the full
# workspace + node_modules and run `next start`.
#
# This monorepo uses per-app pnpm lockfiles (apps/*/pnpm-lock.yaml); the
# root lockfile is a stub. Install from inside the app dir.
#
# pnpm is pinned to match the root package.json packageManager field - the
# build context never copies root package.json, so corepack can't detect it.

# Payload 3.97.0 requires Node ^22.23.5. 22.24.0 is the December 2026
# security release; 22.23.4 is below that floor.
FROM node:22.24.0-alpine AS base
RUN apk add --no-cache libc6-compat
# Shared corepack home so the pinned pnpm is usable by BOTH root (build) and
# the non-root `node` user (runtime) - a per-user corepack cache would make
# `pnpm start` re-fetch pnpm as node and fail offline.
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable && corepack prepare pnpm@10.13.1 --activate && chmod -R a+rX /opt/corepack
WORKDIR /repo

FROM base AS deps
COPY pnpm-workspace.yaml .npmrc ./
COPY apps/cms/package.json apps/cms/pnpm-lock.yaml apps/cms/.npmrc apps/cms/
WORKDIR /repo/apps/cms
RUN pnpm install --frozen-lockfile

FROM deps AS builder
COPY apps/cms/. /repo/apps/cms/
# BUILD_SHA must be present AT BUILD TIME: next.config's headers() is
# evaluated during `next build` and baked into the routes manifest that
# `next start` serves from - a runtime env var is too late.
ARG BUILD_SHA=dev
ENV BUILD_SHA=$BUILD_SHA
# Only a later build in the same folder reads .next/cache, and the image never
# builds again. It goes in this RUN, because a later one would leave it in the
# build cache the deploy pushes. .next moves out of /repo so the runner can copy
# it once, with its own owner. The modules go too: the runner takes them from
# deps, and copying them from here would store them again.
RUN pnpm build && rm -rf .next/cache node_modules && mv .next /next-build

FROM base AS runner
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# The modules get a layer of their own, straight from deps, so a deploy that
# changes only code reuses it. From builder they would be new on every deploy.
COPY --from=deps /repo /repo
COPY --from=builder /repo/apps/cms /repo/apps/cms
WORKDIR /repo/apps/cms
# Non-root at runtime. node needs write access to Next's runtime cache only
# (no media in this app - v1 has no uploads). Not a RUN chown: that stores every
# file of .next in a second layer.
COPY --from=builder --chown=node:node /next-build .next
USER node
EXPOSE 3000
# Required env at runtime: PAYLOAD_SECRET, DATABASE_URL, PUBLIC_SITE_URL
# (the single public origin - feeds cors/csrf and the WebAuthn RP ID).
# Migrations are NOT run at container start (an Inquirer prompt for schema
# drift would block startup with no TTY, and a buggy migration would
# crash-loop). Run `pnpm payload migrate` before the new image starts: the
# deploy workflow's migrate job does, and so does a compose setup service.
CMD ["pnpm", "start"]
