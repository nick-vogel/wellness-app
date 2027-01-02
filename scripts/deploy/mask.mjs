#!/usr/bin/env node
// `node scripts/deploy/mask.mjs NAME...`: hides the parts of each URL secret
// from the rest of the job's log. GitHub hides a secret only where the whole
// value is printed, and an error names its parts: "could not connect to server
// at <host>", "password authentication failed for user <user>". The log of a
// public repo is public.
import { pathToFileURL } from 'node:url'

const decoded = (text) => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** The parts of a URL that say where something is or how to get in. */
export const partsToMask = (value) => {
  const url = new URL(value)
  const database = /^postgres(ql)?:$/.test(url.protocol)
  // A web address's short path words (api, deploy) are no secret, and hiding
  // them would blank ordinary log lines. A webhook's token is long.
  const path = url.pathname.split('/').filter((part) => database || part.length >= 12)
  const parts = [url.host, url.hostname, url.username, url.password, ...path]
  return [...new Set(parts.flatMap((part) => [part, decoded(part)]))].filter((part) => part.length >= 4)
}

const main = () => {
  for (const name of process.argv.slice(2)) {
    const value = process.env[name]
    if (!value) {
      console.error(`::error::${name} is not set, so its parts can't be hidden from the log.`)
      process.exit(1)
    }
    let parts
    try {
      parts = partsToMask(value)
    } catch {
      console.error(`::error::${name} is not a URL.`)
      process.exit(1)
    }
    for (const part of parts) console.log(`::add-mask::${part}`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
