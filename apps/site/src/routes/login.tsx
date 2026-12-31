import { useState } from 'react'
import { Link, createFileRoute } from '@tanstack/react-router'

import { passkeySignIn } from '@/lib/auth'

export const Route = createFileRoute('/login')({
  component: Login,
})

function Login() {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const signIn = async () => {
    setBusy(true)
    setError(null)
    try {
      await passkeySignIn()
      // Full document load so the SSR guard sees the new session cookie.
      window.location.href = '/'
    } catch {
      // Cancelled, timed out, or failed: back to the sign-in screen with a
      // retry prompt. There is no fallback auth method.
      setError('Sign-in did not complete. Try again with your passkey.')
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 p-6">
      <h1 className="text-3xl font-bold text-indigo-900">Wellness</h1>
      <p className="text-sm text-gray-600">Sign in to see your day.</p>
      {error ? (
        <p role="alert" className="max-w-xs rounded-md bg-red-50 p-3 text-center text-sm text-red-700">
          {error}
        </p>
      ) : null}
      <button
        type="button"
        onClick={signIn}
        disabled={busy}
        className="min-h-12 w-full max-w-xs rounded-lg bg-indigo-600 px-6 py-3 text-base font-medium text-white disabled:opacity-50"
      >
        {busy ? 'Waiting for your passkey...' : error ? 'Try again' : 'Sign in with passkey'}
      </button>
      <Link to="/privacy" className="text-sm text-indigo-700 underline">
        Privacy policy
      </Link>
    </main>
  )
}
