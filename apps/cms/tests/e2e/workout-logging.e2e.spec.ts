import { expect, test } from '@playwright/test'

import type { SessionLog, User, WeekProgram, WorkoutDayTemplate } from '@/payload-types'

import {
  PHONE,
  addVirtualAuthenticator,
  api,
  gotoHydrated,
  issueEnrollmentLink,
  myUser,
  resetOwnSessionLogs,
  shotDir,
} from './helpers'
import { SITE_URL } from './helpers/urls'

// Phase 4 Step 4 gate, phone-width half: log a real session through the
// /workouts flow at 390px against the real workout seed.
//
// This file runs in any position, on a fresh seed or a used database.

const SHOTS = shotDir('workout-logging')

/**
 * A STRENGTH `session-logs` row read at `depth=1`.
 *
 * Derived from the generated `SessionLog` rather than hand-written, per the
 * repo's Payload rules. Two axes are narrowed, and they are different things:
 *
 *   - **The union.** `depth=1` populates relationships, so `number | Doc`
 *     becomes `Doc`. The type cannot see depth, because depth is a runtime
 *     choice.
 *   - **The optionality.** `program` and `programDay` are `?:` and nullable in
 *     the generated type, because an AD-HOC log (the Walk this file logs later)
 *     genuinely has neither. They are non-null HERE only because this read is
 *     of a programmed session.
 *
 * The name says `Strength` for that reason. **Do not reuse it for the cardio
 * read**, where the generated optionality is the truth.
 */
type PopulatedStrengthLog = Omit<
  SessionLog,
  'member' | 'program' | 'programDay' | 'entries'
> & {
  member: User
  program: WeekProgram
  programDay: WorkoutDayTemplate
  entries: NonNullable<SessionLog['entries']>
}

test('log a session from a phone-width viewport', async ({ browser }, testInfo) => {
  testInfo.setTimeout(180_000)
  const context = await browser.newContext({ viewport: PHONE })
  const page = await context.newPage()
  await addVirtualAuthenticator(page)

  await gotoHydrated(page, issueEnrollmentLink('alex@example.com'))
  await page.getByRole('button', { name: 'Create passkey' }).click()
  await page.waitForURL(`${SITE_URL}/`)

  // The precondition this spec used to inherit: NO session-logs of its own.
  //
  // It asserts on a list it then writes to, so a second run against the same
  // database sees today's leftovers alongside the ones it just made. What that
  // actually breaks is narrower than it looks, and it was measured rather than
  // assumed (see the phase 3 execution log):
  //
  //   - The `Last: ...` lines DO survive a rerun. `lastSessionFor` sorts
  //     `-date,-createdAt` and takes one row, so the newest log always wins and
  //     it is always the one this run just wrote.
  //   - The LINK assertions do not. `/today: A Legs/i` and `/today: Walk/i`
  //     match one element per logged session, so the second run hits a strict
  //     mode violation with two.
  //
  // `resetOwnSessionLogs` clears the caller's own rows only, which is not a
  // limitation to work around but the access rule: `session-logs` READS are
  // household-shared while DELETE is own-row.
  await resetOwnSessionLogs(page)

  // Reach /workouts through the daily view's header link.
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: 'Workouts' }).click()
  await page.waitForURL('**/workouts')

  // Program -> day -> pre-sized form (A week 5x5 => five set rows).
  await page.getByRole('button', { name: /A week 5x5/ }).click()
  await page.screenshot({ path: `${SHOTS}/01-program-picked.png` })
  await page.getByRole('button', { name: 'A Legs', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'A Legs (5x5)' })).toBeVisible()

  const squat = page.locator('fieldset', { hasText: 'BB Back Squat' })
  await expect(squat.locator('input')).toHaveCount(10) // 5 sets x reps+weight
  await page.screenshot({ path: `${SHOTS}/02-logging-form.png` })

  // Fill three real sets on the squat and one on the goblet squat.
  for (const [index, reps, weight] of [
    [0, '5', '185'],
    [1, '5', '185'],
    [2, '4', '190'],
  ] as const) {
    await squat.locator('input[inputmode="numeric"]').nth(index).fill(reps)
    await squat.locator('input[inputmode="decimal"]').nth(index).fill(weight)
  }
  const goblet = page.locator('fieldset', { hasText: 'Goblet Squat' })
  await goblet.locator('input[inputmode="numeric"]').first().fill('10')
  await goblet.locator('input[inputmode="decimal"]').first().fill('50')

  await page.getByRole('button', { name: 'Save session' }).click()
  await expect(page.getByRole('status')).toContainText('Session logged for')
  await page.screenshot({ path: `${SHOTS}/03-session-saved.png` })

  // The log exists via the API with this member, program, day, and entries.
  //
  // Scoped by member, per contract rule 3. `session-logs` READS are
  // household-shared while `resetOwnSessionLogs` can only delete Alex's rows,
  // so an unscoped `sort=-createdAt&limit=1` would hand back Sam's newest log
  // the moment anything logs a session as her, and the assertions below would
  // fail on a spec that did nothing wrong.
  // `myUser` rather than `me`: `me` returns `any`, so a lost session would
  // surface as "Cannot read properties of null" at whatever line first touched
  // it. `myUser` throws naming the problem.
  const { id: memberId } = await myUser(page)
  const logs = await api<{ docs: PopulatedStrengthLog[] }>(
    page,
    `/api/session-logs?depth=1&sort=-createdAt&limit=1&where[member][equals]=${memberId}`,
  )
  // Asserted, not asserted-away. An empty result means the save did not land,
  // and that deserves a diff rather than a TypeError three lines down.
  expect(logs.docs).toHaveLength(1)
  const log = logs.docs[0]!
  expect(log.member.email).toBe('alex@example.com')
  expect(log.program.name).toBe('A week 5x5')
  expect(log.programDay.name).toBe('A Legs')
  expect(log.entries).toHaveLength(2)
  expect(log.entries[0].sets).toHaveLength(3)
  expect(log.entries[1].sets).toHaveLength(1)

  // AC 17 in the logging flow: re-entering the day (now under C week, which
  // shares A Legs) shows the just-logged session as each exercise's most
  // recent prior one - across programs.
  await page.getByRole('button', { name: 'Log another' }).click()
  await page.getByRole('button', { name: /C week 3x8-12/ }).click()
  await page.getByRole('button', { name: 'A Legs', exact: true }).click()
  const squatAgain = page.locator('fieldset', { hasText: 'BB Back Squat' })
  await expect(squatAgain.getByText(/Last: today \(A week 5x5\) - 5x185, 5x185, 4x190 lbs/)).toBeVisible()
  const gobletAgain = page.locator('fieldset', { hasText: 'Goblet Squat' })
  await expect(gobletAgain.getByText(/Last: .* - 10x50 lbs/)).toBeVisible()
  // An exercise with no history says so.
  const lunges = page.locator('fieldset', { hasText: 'Lunges' })
  await expect(lunges.getByText('No prior session.')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/04-last-session-lines.png` })

  // --- Session detail page: view and edit the logged session. ---
  await page.getByRole('link', { name: /today: A Legs/i }).click()
  await page.waitForURL(/\/workouts\/\d+/)
  await expect(page.getByRole('heading', { name: 'A Legs' })).toBeVisible()
  const squatCard = page.locator('fieldset', { hasText: 'BB Back Squat' })
  // Third set logged 4x190; correct it to 5x190 and save.
  await expect(squatCard.locator('input[inputmode="numeric"]').nth(2)).toHaveValue('4')
  await squatCard.locator('input[inputmode="numeric"]').nth(2).fill('5')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('status')).toContainText('Session updated.')
  await page.screenshot({ path: `${SHOTS}/05-session-edited.png` })

  // --- Quick cardio: log a walk with distance + hh:mm:ss time. ---
  await page.getByRole('link', { name: 'Workouts' }).click()
  await page.waitForURL('**/workouts')
  await page.getByRole('button', { name: 'Walk', exact: true }).click()
  await page.getByLabel('Distance (mi)').fill('2.1')
  await page.getByLabel('mm', { exact: true }).fill('32')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('status')).toContainText('Session logged for today')
  // The logged list shows the ad-hoc walk with its cardio summary.
  const walkRow = page.getByRole('link', { name: /today: Walk/i })
  await expect(walkRow).toContainText('2.1 mi, 32:00')
  await page.screenshot({ path: `${SHOTS}/06-quick-cardio.png` })

  await context.close()
})
