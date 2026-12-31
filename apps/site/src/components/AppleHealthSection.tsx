import { useEffect, useRef, useState } from 'react'

import { ErrorLine } from '@/components/ErrorLine'
import { api } from '@/lib/api'
import type { Me } from '@/lib/auth'
import { isIosApp, onHealthSynced, tellIosApp } from '@/lib/iosApp'

// Formatted after mount, in the browser's own zone: the server renders in the
// container's zone, so formatting during SSR would show the wrong clock time
// and fail hydration.
function LocalTime({ iso, withTime }: { iso: string; withTime: boolean }) {
  const [label, setLabel] = useState('')
  useEffect(() => {
    const at = new Date(iso)
    setLabel(
      withTime
        ? at.toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
          })
        : at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
    )
  }, [iso, withTime])
  return <time dateTime={iso}>{label}</time>
}

/**
 * The Apple Health connection (wellness#56, wellness#115). The iPhone app makes
 * the sync token itself, so no token is ever shown here. Anywhere else, this
 * says when the last sync was and can cut the connection.
 */
export function AppleHealthSection({
  syncToken,
  onChanged,
}: {
  syncToken: Me['syncToken']
  onChanged: () => void
}) {
  const [inApp, setInApp] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => setInApp(isIosApp()), [])

  const changed = useRef(onChanged)
  useEffect(() => {
    changed.current = onChanged
  }, [onChanged])
  useEffect(() => onHealthSynced(() => changed.current()), [])

  const disconnect = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await api('/health-sync/token', { method: 'DELETE' })
      if (!res.ok) throw new Error('disconnect failed')
      tellIosApp('health-disconnected')
      onChanged()
    } catch {
      setError('Could not disconnect Apple Health. Try again.')
    } finally {
      setBusy(false)
    }
  }

  const button = 'min-h-12 rounded-lg px-6 py-3 text-base font-medium disabled:opacity-50'

  return (
    <section className="flex flex-col gap-3" data-testid="apple-health-section">
      <h2 className="text-lg font-medium">Apple Health</h2>

      <p className="text-sm text-gray-600" data-testid="health-connection">
        {syncToken.createdAt ? (
          <>
            Connected <LocalTime iso={syncToken.createdAt} withTime={false} />. Your weight, active
            energy and steps sync on their own.
          </>
        ) : inApp ? (
          'Connect Apple Health to bring in your weight, active energy and steps.'
        ) : (
          'Not connected. Open the Wellness app on your iPhone to connect Apple Health.'
        )}
      </p>

      <p className="text-sm text-gray-600" data-testid="sync-last-synced">
        {syncToken.lastSyncedAt ? (
          <>
            Last synced <LocalTime iso={syncToken.lastSyncedAt} withTime />
          </>
        ) : (
          'Not synced yet'
        )}
      </p>

      {inApp ? (
        <button
          type="button"
          onClick={() => tellIosApp('open-health')}
          className={`${button} bg-indigo-600 text-white`}
        >
          {syncToken.createdAt ? 'Apple Health settings' : 'Connect Apple Health'}
        </button>
      ) : null}

      {syncToken.createdAt ? (
        <button
          type="button"
          onClick={() => void disconnect()}
          disabled={busy}
          className={`${button} border border-gray-300`}
        >
          Disconnect Apple Health
        </button>
      ) : null}

      {error ? <ErrorLine message={error} /> : null}
    </section>
  )
}
