import { PUBLIC_API_BASE } from '@/lib/api'
import { HEALTH_SYNCED } from '@/lib/iosApp'
import { newestSessionsPath } from '@/lib/workouts'

export const DAY_PATH = '/daily/state'

/**
 * The day's own workouts are among these, and the page picks them out by its date,
 * which is not known when they are asked for. The latest date comes first, so they
 * are missing only behind ten others dated that day or later.
 */
export const dayWorkoutsPath = (memberId: number) => newestSessionsPath(memberId, 10)

/** A phone can suspend the page before it starts and wake it on another day. */
const MAX_AGE_MS = 10_000

type Early = { at: number; day?: Promise<Response>; workouts?: Promise<Response> }
type DayWindow = Window & { __early?: Early }

/**
 * Asks for the day while the browser is still fetching the JavaScript (wellness#227),
 * and for the workouts, whose box would push the day's checklist down if it came
 * after it (wellness#229).
 *
 * - `readyState`: the router runs a route's head script again when it renders the
 *   route in the browser. The page asks for itself by then, and a page that failed
 *   to load would leave an answer nobody takes.
 * - `no-store`: while Chromium loads a page for the Back button, it answers
 *   requests from its HTTP cache, which would show the day as it was last time.
 * - The listener: a health sync can finish after the early read and before the page
 *   listens for it. This covers a page the app loads again. On a cold launch the app
 *   announces no sync until its first page has loaded (WebModel.swift), so the day
 *   then shows what was there before the sync until it is next loaded.
 */
export const askEarly = (memberId: number) => `if(document.readyState==='loading'){
const ask=function(url){const answer=fetch(url,{credentials:'include',cache:'no-store'});answer.catch(function(){});return answer};
window.__early={at:Date.now(),day:ask(${JSON.stringify(PUBLIC_API_BASE + DAY_PATH)}),workouts:ask(${JSON.stringify(PUBLIC_API_BASE + dayWorkoutsPath(memberId))})};
addEventListener(${JSON.stringify(HEALTH_SYNCED)},function(){delete window.__early},{once:true})}`

/**
 * An early answer, for its first caller only: every later load needs a fresh one.
 * Its age counts from when it was asked for, because an answer that came in while
 * the phone was suspended looks new when it wakes.
 */
export const takeEarly = (name: 'day' | 'workouts'): Promise<Response> | undefined => {
  const early = (window as DayWindow).__early
  const answer = early?.[name]
  if (early) delete early[name]
  return early && Date.now() - early.at <= MAX_AGE_MS ? answer : undefined
}
