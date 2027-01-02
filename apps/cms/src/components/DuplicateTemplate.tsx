'use client'

import { Button, useDocumentInfo } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import type { Dinner, MealDayTemplate, User } from '@/payload-types'
import { getJson, writeDoc } from './adminFetch'
import { listNames, LoadError } from './LoadError'
import { relationshipId } from './relationshipId'

// "Duplicate to..." for day templates. Payload's built-in Duplicate saves an
// EXACT copy, which the (member, dinner, withGate) uniqueness hook rejects
// unconditionally - the button could never succeed, so it is disabled on the
// collection (top-level disableDuplicate) and this control replaces it: same
// rows, with one or more of the three key fields changed. The uniqueness hook
// stays the single guard; picking a combination that already exists surfaces
// its error message as-is.

type Option = { id: number | string; label: string }

// Generated types, so a new row field breaks the compile here instead of the
// copy silently dropping it from every duplicated template.
type TemplateRow = NonNullable<MealDayTemplate['rows']>[number]
type TemplateDoc = Pick<MealDayTemplate, 'member' | 'dinner' | 'withGate' | 'rows'>

type Target = { member: string; dinner: string; withGate: boolean }

export const DuplicateTemplate: React.FC = () => {
  const { id } = useDocumentInfo()

  const [members, setMembers] = useState<Option[]>([])
  const [dinners, setDinners] = useState<Option[]>([])
  // What the saved doc says, and what was picked here instead. Held apart, so
  // another try after a failed load fills only what was not picked.
  const [saved, setSaved] = useState<Target>({ member: '', dinner: '', withGate: false })
  const [picked, setPicked] = useState<{ id?: number | string; target: Partial<Target> }>({
    target: {},
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [failedLoads, setFailedLoads] = useState<string[]>([])
  const [attempt, setAttempt] = useState(0)

  const { member, dinner, withGate } = { ...saved, ...(picked.id === id ? picked.target : {}) }
  const pick = (target: Partial<Target>) =>
    setPicked((prev) => ({ id, target: prev.id === id ? { ...prev.target, ...target } : target }))

  useEffect(() => {
    if (!id) return
    let cancelled = false
    void Promise.all([
      getJson<{ docs: User[] }>('/api/users?limit=10&depth=0'),
      getJson<{ docs: Dinner[] }>('/api/dinners?limit=200&depth=0&sort=name'),
      getJson<TemplateDoc>(`/api/meal-day-templates/${id}?depth=0`),
    ]).then(([users, dinnerDocs, doc]) => {
      if (cancelled) return
      setFailedLoads([
        ...(users.ok ? [] : ['the members']),
        ...(dinnerDocs.ok ? [] : ['the dinners']),
        ...(doc.ok ? [] : ['this template']),
      ])
      if (users.ok) setMembers(users.data.docs.map((u) => ({ id: u.id, label: u.name })))
      if (dinnerDocs.ok) setDinners(dinnerDocs.data.docs.map((d) => ({ id: d.id, label: d.name })))
      if (!doc.ok) return
      // Prefill from the saved doc: duplicating usually means "same day,
      // other member" or "same member, other dinner", so starting from the
      // current keys leaves one change to make. depth=0 delivers plain ids.
      setSaved({
        member: relationshipId(doc.data.member) ?? '',
        dinner: relationshipId(doc.data.dinner) ?? '',
        withGate: Boolean(doc.data.withGate),
      })
    })
    return () => {
      cancelled = true
    }
  }, [id, attempt])

  // Duplicate only exists for a SAVED doc: an unsaved one has no rows to copy.
  if (!id) return null

  const duplicate = async () => {
    setBusy(true)
    setError(null)
    try {
      // Rows come from the SAVED doc, deliberately: unsaved row edits belong
      // to this doc's editing session, not to the copy.
      const source = await getJson<TemplateDoc>(`/api/meal-day-templates/${id}?depth=0`)
      if (!source.ok) throw new Error('Could not load this template.')
      const copy = await writeDoc<Pick<MealDayTemplate, 'id'>>(
        'POST',
        '/api/meal-day-templates',
        {
          member: Number(member),
          dinner: Number(dinner),
          withGate,
          // The whole row travels (minus its array id), so a field added to
          // rows later is copied by default instead of silently dropped.
          rows: (source.data.rows ?? []).map(({ id: _rowId, ...row }: TemplateRow) => ({
            ...row,
            food: typeof row.food === 'object' ? row.food.id : row.food,
          })),
        },
        'Could not duplicate the template.',
      )
      window.location.assign(`/admin/collections/meal-day-templates/${copy.id}`)
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }} data-testid="duplicate-template">
      <div style={{ fontWeight: 600, marginBottom: '0.5rem' }}>Duplicate this template</div>
      <div style={{ fontSize: '0.85rem', opacity: 0.8, marginBottom: '0.5rem' }}>
        Copies the saved rows to a new (member, dinner, gate) combination. At least one of the
        three has to differ, since only one template may exist per combination.
      </div>
      {failedLoads.length > 0 ? (
        <LoadError
          testId="duplicate-load-error"
          message={`Could not load ${listNames(failedLoads)}.`}
          onRetry={() => {
            setFailedLoads([])
            setAttempt((n) => n + 1)
          }}
        />
      ) : null}
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <select
          value={member}
          onChange={(e) => pick({ member: e.target.value })}
          aria-label="Duplicate for member"
          data-testid="duplicate-member"
        >
          {members.map((option) => (
            <option key={option.id} value={String(option.id)}>
              {option.label}
            </option>
          ))}
        </select>
        <select
          value={dinner}
          onChange={(e) => pick({ dinner: e.target.value })}
          aria-label="Duplicate for dinner"
          data-testid="duplicate-dinner"
        >
          {dinners.map((option) => (
            <option key={option.id} value={String(option.id)}>
              {option.label}
            </option>
          ))}
        </select>
        <label style={{ display: 'flex', gap: '0.35rem', alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={withGate}
            onChange={(e) => pick({ withGate: e.target.checked })}
            data-testid="duplicate-with-gate"
          />
          with gate
        </label>
        <Button
          onClick={() => void duplicate()}
          disabled={busy || !member || !dinner}
          size="small"
          buttonStyle="secondary"
        >
          {busy ? 'Duplicating...' : 'Duplicate to...'}
        </Button>
      </div>
      {error ? (
        <div style={{ color: 'var(--theme-error-500)', marginTop: '0.5rem' }} data-testid="duplicate-error">
          {error}
        </div>
      ) : null}
    </div>
  )
}
