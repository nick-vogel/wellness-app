import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'

import { EnrollError, passkeyEnroll } from '@/lib/auth'

export const Route = createFileRoute('/enroll')({
  component: Enroll,
})

function Enroll() {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const enroll = async () => {
    setBusy(true)
    setError(null)
    // The token rides the URL fragment so it never reaches server logs; it
    // is only read here, in the browser.
    const token = window.location.hash.slice(1)
    if (!token) {
      setError('This enrollment link is missing its token. Ask for a fresh link.')
      setBusy(false)
      return
    }
    try {
      await passkeyEnroll(token)
      // Enrollment signs you in; full load so SSR sees the cookie.
      window.location.href = '/'
    } catch (e) {
      setError(
        e instanceof EnrollError ? e.message : 'Passkey setup did not complete. Try again.',
      )
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <h1 className="text-3xl font-bold text-indigo-900">Set up your passkey</h1>
      <p className="max-w-xs text-center text-sm text-gray-600">
        This one-time link registers a passkey for your account on this device.
      </p>
      {error ? (
        <p role="alert" className="max-w-xs rounded-md bg-red-50 p-3 text-center text-sm text-red-700">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        onClick={enroll}
        disabled={busy}
        className="min-h-12 w-full max-w-xs rounded-lg bg-indigo-600 px-6 py-3 text-base font-medium text-white disabled:opacity-50"
      >
        {busy ? 'Waiting for your passkey...' : error ? 'Try again' : 'Create passkey'}
      </button>
    </main>
  )
}
