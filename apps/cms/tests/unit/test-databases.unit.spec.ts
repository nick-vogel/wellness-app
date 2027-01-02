import { describe, expect, it } from 'vitest'

import { abandonedDatabases, needsOwnModules } from '../../scripts/test-databases.mjs'

// An integration file that changes what an import gives would change every file
// after it on the same worker, so vitest.config.mts runs it apart.
describe('needsOwnModules', () => {
  it.each([
    ["swaps a module", "vi.mock('@simplewebauthn/server', () => ({}))"],
    ['sets the environment before its imports', "vi.hoisted(() => {\n  process.env.PUBLIC_SITE_URL = 'x'\n})"],
    ['stubs the environment', "vi.stubEnv('PUBLIC_SITE_URL', 'x')"],
    ['loads modules again', 'vi.resetModules()'],
  ])('a file that %s runs apart', (_, source) => {
    expect(needsOwnModules(source)).toBe(true)
  })

  it('a file that only spies or moves the clock shares its modules', () => {
    expect(needsOwnModules("vi.spyOn(payload, 'update')\nvi.useFakeTimers()\nvi.mocked(fn)")).toBe(false)
  })
})

// Every checkout on the Mac shares one Postgres, so a run may drop only what a
// dead run left.
describe('abandonedDatabases', () => {
  const abandoned = (names: string[]) => abandonedDatabases(names, (pid) => pid === 200)

  it('takes the databases of a run that is no longer alive, and no live run’s', () => {
    expect(abandoned(['wellness_test_100_1', 'wellness_test_100_2', 'wellness_test_200_1'])).toEqual([
      'wellness_test_100_1',
      'wellness_test_100_2',
    ])
  })

  it('takes nothing that this suite did not name', () => {
    expect(
      abandoned(['wellness', 'wellness_test', 'wellness_test_1', 'wellness_e2e_100_1', 'my_wellness_test_100_1']),
    ).toEqual([])
  })
})
