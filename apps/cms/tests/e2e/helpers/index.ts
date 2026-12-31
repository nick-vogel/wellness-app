// The shared e2e harness. Every spec imports from here; no spec re-declares a
// helper locally (spec AC 1, whose check is a grep for the old declarations).
//
// The rule this module exists to make cheap: a spec provisions or resets, through
// the app's real surfaces, every piece of state it asserts on, and assumes only
// the global-setup seed. Reaching the database directly is not available here by
// design - see `api` in ./api, which issues its calls from inside the page and so
// gets exactly the access control a real user gets.

export {
  AUTHENTICATOR_OPTIONS,
  addVirtualAuthenticator,
  enrollAndLand,
  issueEnrollmentLink,
  signIn,
} from './auth'
export { HOOK_TIMEOUT, PHONE, gotoHydrated, shotDir } from './page'
export { householdDaysAgoIso } from './household-day'
export { api, createFood, me } from './api'
export {
  deleteFixturesByPrefix,
  getOwnMacroTargets,
  getOwnTrackingMode,
  myUser,
  provisionOwnDay,
  resetOwnDay,
  resetOwnPasskeys,
  resetOwnSessionLogs,
  resetOwnWeight,
  restoreOwnMacroTargets,
  setOwnMacroTargets,
  setOwnTrackingMode,
  type MacroTargets,
  type TrackingMode,
} from './reset'
export {
  MEAL_TEARDOWN,
  NAME_FIELD,
  TEARDOWN,
  WORKOUT_TEARDOWN,
  type FixtureKind,
  type TeardownStep,
} from './teardown-order'
