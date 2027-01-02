#!/usr/bin/env bash
# Passes once the live origin answers <path> with this build's sha:
#   EXPECTED_SHA=<sha> SITE_URL=<origin> bash scripts/verify-deploy.sh <cms|site> <path>
set -euo pipefail

name=${1:?service name required}
path=${2:?probe path required}
: "${EXPECTED_SHA:?EXPECTED_SHA must be non-empty}"
: "${SITE_URL:?SITE_URL must be non-empty}"
cache_bust=${GITHUB_RUN_ID:+${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT:-1}-$$}
cache_bust=${cache_bust:-$(date +%s)-$$}

for attempt in 1 2 3 4 5; do
  # A refused or dropped connection is a missed attempt, not a failed deploy.
  # The query string gets past Cloudflare's cache.
  headers=$(curl -sSI --max-time 10 "${SITE_URL}${path}?cb=${cache_bust}-${attempt}" || true)
  actual=$(awk 'tolower($0) ~ /^x-wellness-build:/ {print $2}' <<<"${headers}" | tr -d '\r\n ')
  echo "attempt ${attempt}: x-wellness-build=${actual:-<missing>} expected=${EXPECTED_SHA}"
  if [ "${actual}" = "${EXPECTED_SHA}" ]; then
    echo "deployed ${name} sha matches"
    exit 0
  fi
  sleep "${VERIFY_DELAY:-20}"
done
echo "::error::Deployed ${name} build sha did not match ${EXPECTED_SHA} after 5 attempts."
echo "::error::Live ${path} serves a different (or no) build. Check Dokploy wellness-${name} + Traefik routing."
exit 1
