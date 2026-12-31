import { describe, it, expect } from 'vitest'

import { resolvePort, resolvePorts, splitDatabaseUrl } from '../e2e/helpers/urls'

// Guards the pure parts of the e2e port and database seam
// (`tests/e2e/helpers/urls.ts`).
//
// WHY THIS FILE EXISTS (#29). Before this seam, 3000, 3001 and `wellness_e2e`
// were literals, so only ONE checkout on the machine could run the e2e suite at
// a time. The failure mode of a BROKEN seam is worse than the literals were: a
// bad override that quietly falls back to the default puts two lanes back on
// one database, and the symptom is a flaky run rather than an error. Every
// fallback path below is therefore pinned.

describe('resolvePort: an override is used, or it is an error', () => {
  it('uses the fallback when the variable is not set', () => {
    expect(resolvePort('SITE_PORT', undefined, 3000)).toBe(3000)
  })

  it('uses the fallback when the variable is empty', () => {
    expect(resolvePort('SITE_PORT', '', 3000)).toBe(3000)
  })

  it('uses the override when it is a port number', () => {
    expect(resolvePort('SITE_PORT', '3100', 3000)).toBe(3100)
  })

  // THE SILENT-COLLISION CASE. A typo must never fall back to the shared
  // default, because that is exactly the collision this module removes.
  it('throws on a value that is not a number, rather than falling back', () => {
    expect(() => resolvePort('SITE_PORT', 'three thousand', 3000)).toThrow('SITE_PORT')
  })

  it('throws on a non-integer port', () => {
    expect(() => resolvePort('CMS_PORT', '3001.5', 3001)).toThrow('CMS_PORT')
  })

  it('throws on a port outside the legal range', () => {
    expect(() => resolvePort('CMS_PORT', '70000', 3001)).toThrow('CMS_PORT')
  })
})

describe('resolvePorts: the two servers need two ports', () => {
  it('defaults to the historical pair when nothing is set', () => {
    expect(resolvePorts({})).toEqual({ sitePort: 3000, cmsPort: 3001 })
  })

  it('takes both overrides', () => {
    expect(resolvePorts({ SITE_PORT: '3100', CMS_PORT: '3101' })).toEqual({
      sitePort: 3100,
      cmsPort: 3101,
    })
  })

  // Two servers on one port is a deadlock dressed up as a webServer timeout,
  // and Playwright's message for it names neither variable.
  it('throws when both ports are the same', () => {
    expect(() => resolvePorts({ SITE_PORT: '3100', CMS_PORT: '3100' })).toThrow('two ports')
  })

  // The overlooked half of the same mistake: one override moved, the other left
  // on its default, landing both on 3001.
  it('throws when an override collides with the other default', () => {
    expect(() => resolvePorts({ SITE_PORT: '3001' })).toThrow('two ports')
  })
})

describe('splitDatabaseUrl: global-setup DROPs whatever this returns', () => {
  const DEFAULT = 'postgresql://wellness:wellness@localhost:5433/wellness_e2e'

  it('reads the database name out of the connection string', () => {
    expect(splitDatabaseUrl(DEFAULT).database).toBe('wellness_e2e')
  })

  it('points the admin connection at the maintenance database', () => {
    expect(splitDatabaseUrl(DEFAULT).adminUrl).toContain('/postgres')
  })

  it('keeps the credentials and the host of the original', () => {
    const { adminUrl } = splitDatabaseUrl(DEFAULT)
    expect(adminUrl).toContain('wellness:wellness@localhost:5433')
  })

  it('reads a lane database name', () => {
    expect(
      splitDatabaseUrl('postgresql://wellness:wellness@localhost:5433/wellness_e2e_lane29').database,
    ).toBe('wellness_e2e_lane29')
  })

  it('throws when the url names no database', () => {
    expect(() => splitDatabaseUrl('postgresql://wellness:wellness@localhost:5433')).toThrow(
      'names no database',
    )
  })

  // Dropping the maintenance database takes the whole server with it, and the
  // error Postgres raises for it explains nothing.
  it('refuses to point at the postgres maintenance database', () => {
    expect(() => splitDatabaseUrl('postgresql://wellness:wellness@localhost:5433/postgres')).toThrow(
      'maintenance database',
    )
  })

  // THE DEV DATABASE IS NEVER AN E2E TARGET (eng-pipeline#55). The env wrapper
  // drops a stray E2E_DATABASE_URL from apps/cms/.env, but playwright.config.ts
  // loads that .env again with dotenv, so a stray line naming the dev database
  // would reach the DROP above. DATABASE_URL names the dev database in every
  // source (the SOPS file, .env or the shell), so a match is refused by name.
  const DEV = 'postgresql://wellness:wellness@localhost:5433/wellness'

  it('refuses the database DATABASE_URL names, the dev database', () => {
    expect(() => splitDatabaseUrl(DEV, DEV)).toThrow('dev database')
  })

  it('refuses the dev database however the url spells its host and credentials', () => {
    expect(() => splitDatabaseUrl('postgres://other:pw@localhost:5433/wellness?sslmode=disable', DEV)).toThrow(
      'dev database',
    )
  })

  it('allows another database on the same server', () => {
    expect(splitDatabaseUrl('postgresql://wellness:wellness@localhost:5433/wellness_e2e', DEV).database).toBe(
      'wellness_e2e',
    )
  })

  it('allows a database of the same name on another server', () => {
    expect(splitDatabaseUrl('postgresql://wellness:wellness@localhost:5434/wellness', DEV).database).toBe('wellness')
  })

  // No DATABASE_URL at all: nothing to compare, and the old behaviour stands.
  it('checks nothing when there is no dev url', () => {
    expect(splitDatabaseUrl(DEV, undefined).database).toBe('wellness')
    expect(splitDatabaseUrl(DEV, '').database).toBe('wellness')
  })
})
