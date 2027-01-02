// Loaded with the page, not on the first tap: an import that fails offline keeps
// failing until a reload, so "Try again" could never work.
import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeader } from '@tanstack/react-start/server'
import type { User } from '@wellness/types'

import { getMe } from '@/lib/payload'
import { PUBLIC_API_BASE } from '@/lib/api'

// Narrowed on purpose: the generated User type's json `transports` field
// trips Start's serializable check, and the UI only
// needs these fields anyway.
export type Me = Pick<User, 'id' | 'name' | 'email'> & {
  passkeys: { credentialId: string; deviceName: string | null; createdAt: string | null }[]
  macroTargets: {
    calories: number | null
    protein: number | null
    carbs: number | null
    fat: number | null
  }
  trackingMode: 'macros' | 'calories'
  weightTrackerEnabled: boolean
  syncToken: { createdAt: string | null; lastSyncedAt: string | null }
}

// Resolves the signed-in member during SSR and client navigations by
// forwarding the incoming request's cookie to the cms /me endpoint.
export const fetchMe = createServerFn({ method: 'GET' }).handler(async (): Promise<Me | null> => {
  const cookie = getRequestHeader('cookie') ?? null
  const me = await getMe(cookie)
  if (!me) return null
  return {
    id: me.id,
    name: me.name,
    email: me.email,
    passkeys: (me.passkeys ?? []).map((p) => ({
      credentialId: p.credentialId,
      deviceName: p.deviceName ?? null,
      createdAt: p.createdAt ?? null,
    })),
    macroTargets: {
      calories: me.macroTargets?.calories ?? null,
      protein: me.macroTargets?.protein ?? null,
      carbs: me.macroTargets?.carbs ?? null,
      fat: me.macroTargets?.fat ?? null,
    },
    // Anything but 'calories' is macros, as on the server (lib/calorieLog.ts).
    trackingMode: me.trackingMode === 'calories' ? 'calories' : 'macros',
    weightTrackerEnabled: Boolean(me.weightTrackerEnabled),
    syncToken: {
      createdAt: me.syncToken?.createdAt ?? null,
      lastSyncedAt: me.syncToken?.lastSyncedAt ?? null,
    },
  }
})

// Browser half of the ceremonies. Each helper returns void on success and
// throws on failure; callers surface the inline error + retry UI.
export async function passkeySignIn(): Promise<void> {
  const optionsRes = await fetch(`${PUBLIC_API_BASE}/users/passkey/login/options`, {
    method: 'POST',
    credentials: 'include',
  })
  if (!optionsRes.ok) throw new Error('could not start sign-in')
  const options = await optionsRes.json()
  const assertion = await startAuthentication({ optionsJSON: options })
  const verifyRes = await fetch(`${PUBLIC_API_BASE}/users/passkey/login/verify`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ response: assertion }),
  })
  if (!verifyRes.ok) throw new Error('sign-in was not accepted')
}

/** A failure in words written for the member, unlike the browser's own. */
export class EnrollError extends Error {}

export async function passkeyEnroll(token: string): Promise<void> {
  const optionsRes = await fetch(`${PUBLIC_API_BASE}/users/passkey/enroll/options`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  })
  // A 5xx says nothing about the link.
  if (optionsRes.status >= 500) throw new Error('could not start passkey setup')
  if (!optionsRes.ok) throw new EnrollError('this enrollment link is invalid or expired')
  const options = await optionsRes.json()
  const registration = await startRegistration({ optionsJSON: options })
  const verifyRes = await fetch(`${PUBLIC_API_BASE}/users/passkey/enroll/verify`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, response: registration }),
  })
  if (!verifyRes.ok) throw new EnrollError('passkey registration was not accepted')
}

export async function passkeyAdd(): Promise<void> {
  const optionsRes = await fetch(`${PUBLIC_API_BASE}/users/passkey/add/options`, {
    method: 'POST',
    credentials: 'include',
  })
  if (!optionsRes.ok) throw new Error('could not start passkey setup')
  const options = await optionsRes.json()
  const registration = await startRegistration({ optionsJSON: options })
  const verifyRes = await fetch(`${PUBLIC_API_BASE}/users/passkey/add/verify`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ response: registration }),
  })
  if (!verifyRes.ok) throw new Error('passkey registration was not accepted')
}

export async function signOut(): Promise<void> {
  const res = await fetch(`${PUBLIC_API_BASE}/users/logout`, {
    method: 'POST',
    credentials: 'include',
  })
  if (!res.ok) throw new Error('sign-out failed')
}
