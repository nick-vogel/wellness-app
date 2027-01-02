'use client'

import { useState } from 'react'

import { pathAfterSignIn } from '../lib/auth/pathAfterSignIn'

// Replaces the built-in admin login view: with disableLocalStrategy the
// email/password form is dead weight, so the admin runs the same passkey
// ceremony as the site. Same-origin fetches; the admin lives on the cms.
export function PasskeyLoginView() {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const signIn = async () => {
    setBusy(true)
    setError(null)
    try {
      const { startAuthentication } = await import('@simplewebauthn/browser')
      const optionsRes = await fetch('/api/users/passkey/login/options', {
        method: 'POST',
        credentials: 'include',
      })
      if (!optionsRes.ok) throw new Error('could not start sign-in')
      const options = await optionsRes.json()
      const assertion = await startAuthentication({ optionsJSON: options })
      const verifyRes = await fetch('/api/users/passkey/login/verify', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ response: assertion }),
      })
      if (!verifyRes.ok) throw new Error('sign-in was not accepted')
      window.location.href = pathAfterSignIn(window.location.search)
    } catch {
      setError('Sign-in did not complete. Try again with your passkey.')
      setBusy(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem', alignItems: 'center' }}>
      <h1>Wellness</h1>
      <p>Sign in with your passkey to manage the household plans.</p>
      {error ? <p role="alert">{error}</p> : null}
      <button type="button" className="btn btn--style-primary btn--size-large" onClick={signIn} disabled={busy} style={{ minHeight: '3rem', padding: '0 1.5rem', cursor: 'pointer' }}>
        {busy ? 'Waiting for your passkey...' : error ? 'Try again' : 'Sign in with passkey'}
      </button>
    </div>
  )
}
