// What no file in the public repo may be or hold, whatever a list says. The
// export and the check before a push (scripts/check-private.mjs) share it.
import { binaryTexts, isBinary } from './binary.mjs'
import { scanText } from './text-scan.mjs'

// Credentials and database dumps by name, and anything that would switch the
// secret scan off for a line or a file.
const FORBIDDEN_NAMES = [
  // .env.example and the integration suite's test.env are the two env files
  // that may ship; test.env holds only the throwaway local test database.
  [/(^|\/)\.env$|(^|\/)\.env\.(?!example$)[^/]+$|(^|\/)(?!test\.env$)[^/]+\.env$/i, 'an env file'],
  [/(^|\/)(\.envrc|\.lane-env|env\.local|\.dev\.vars(\.[^/]+)?)$/i, 'an env file'],
  [/(^|\/)\.(netrc|pgpass)$/i, 'a password file'],
  [/\.(pem|key|p8|p12|pfx|cer|crt|der|keystore|jks|mobileprovision|provisionprofile)$/i, 'a key or certificate'],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, 'an SSH key'],
  [/\.(sql|dump|sqlite|sqlite3|db|bak|csv|tsv|zip|gz|tgz|tar|7z)$/i, 'a data dump or archive'],
  [/(^|\/)\.gitleaks[^/]*$/i, 'a gitleaks config'],
  [/(^|\/)\.git(\/|$)/i, 'git metadata'],
]
const FORBIDDEN_TEXTS = [
  // The [w] keeps this file from matching itself.
  [/gitleaks:allo[w]/i, 'holds a gitleaks allow comment, which would hide a secret from the scan'],
  [/_authToken\s*=/, 'holds an npm auth token line, which never ships'],
]

/** A failure for each rule that keeps a file of this name out. */
export const forbiddenNameFailures = (file, show = (path) => path) =>
  FORBIDDEN_NAMES.filter(([re]) => re.test(file)).map(([, what]) => `${show(file)}: ${what}, which never ships`)

/**
 * Forbidden names, forbidden texts and denylist hits, in paths and contents.
 * `show` turns a path, or a message that can name one, into what a failure
 * prints, for a caller whose output is public. `withoutAllowed` takes out the
 * text that may stand although it holds a denylist entry. The forbidden names
 * and texts are looked for with it still in.
 */
export const scanTree = (tree, denylist, show = (path) => path, withoutAllowed = (text) => text) => {
  const failures = []
  for (const [file, { data }] of tree) {
    const path = show(file)
    failures.push(...forbiddenNameFailures(file, show))
    for (const hit of scanText(withoutAllowed(file), denylist)) {
      failures.push(`${path}: the path holds denylisted ${hit.kind} "${hit.entry}"`)
    }
    let texts
    if (isBinary(data)) {
      try {
        texts = binaryTexts(file, data)
      } catch (error) {
        failures.push(`${path}: a binary file the scan could not read (${show(error.message)})`)
        continue
      }
      if (texts === null) {
        failures.push(`${path}: a binary file in a format the scan cannot read`)
        continue
      }
    } else texts = [data.toString('utf8')]
    for (const text of texts) {
      for (const [re, what] of FORBIDDEN_TEXTS) {
        if (re.test(text)) failures.push(`${path}: ${what}`)
      }
      for (const hit of scanText(withoutAllowed(text), denylist)) {
        const where = texts.length > 1 ? 'inside' : `line ${hit.line}`
        failures.push(`${path}: ${where} holds denylisted ${hit.kind} "${hit.entry}" (${hit.how})`)
      }
    }
  }
  return [...new Set(failures)]
}
