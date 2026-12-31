'use client'

import { Button, useDocumentInfo } from '@payloadcms/ui'
import React, { useEffect, useState } from 'react'

import type { Dinner, MealDayTemplate, User } from '@/payload-types'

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

const get = async <T,>(path: string): Promise<T | null> => {
  try {
    const res = await fetch(path, { credentials: 'include' })
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

export const DuplicateTemplate: React.FC = () => {
  const { id } = useDocumentInfo()

  const [members, setMembers] = useState<Option[]>([])
  const [dinners, setDinners] = useState<Option[]>([])
  const [member, setMember] = useState<string>('')
  const [dinner, setDinner] = useState<string>('')
  const [withGate, setWithGate] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!id) return
    let cancelled = false
    void Promise.all([
      get<{ docs: User[] }>('/api/users?limit=10&depth=0'),
      get<{ docs: Dinner[] }>('/api/dinners?limit=200&depth=0&sort=name'),
      get<TemplateDoc>(`/api/meal-day-templates/${id}?depth=0`),
    ]).then(([users, dinnerDocs, doc]) => {
      if (cancelled) return
      setMembers((users?.docs ?? []).map((u) => ({ id: u.id, label: u.name })))
      setDinners((dinnerDocs?.docs ?? []).map((d) => ({ id: d.id, label: d.name })))
      // Prefill from the saved doc: duplicating usually means "same day,
      // other member" or "same member, other dinner", so starting from the
      // current keys leaves one change to make. depth=0 delivers plain ids.
      const memberId = doc?.member
      const dinnerId = doc?.dinner
      if (memberId != null) setMember(String(typeof memberId === 'object' ? memberId.id : memberId))
      if (dinnerId != null) setDinner(String(typeof dinnerId === 'object' ? dinnerId.id : dinnerId))
      setWithGate(Boolean(doc?.withGate))
    })
    return () => {
      cancelled = true
    }
  }, [id])

  // Duplicate only exists for a SAVED doc: an unsaved one has no rows to copy.
  if (!id) return null

  const duplicate = async () => {
    setBusy(true)
    setError(null)
    try {
      // Rows come from the SAVED doc, deliberately: unsaved row edits belong
      // to this doc's editing session, not to the copy.
      const sourceRes = await fetch(`/api/meal-day-templates/${id}?depth=0`, {
        credentials: 'include',
      })
      if (!sourceRes.ok) throw new Error('could not load this template')
      const source = (await sourceRes.json()) as TemplateDoc
      const res = await fetch('/api/meal-day-templates', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          member: Number(member),
          dinner: Number(dinner),
          withGate,
          // The whole row travels (minus its array id), so a field added to
          // rows later is copied by default instead of silently dropped.
          rows: (source.rows ?? []).map(({ id: _rowId, ...row }: TemplateRow) => ({
            ...row,
            food: typeof row.food === 'object' ? row.food.id : row.food,
          })),
        }),
      })
      const body = (await res.json()) as {
        doc?: { id: number | string }
        errors?: { message?: string }[]
      }
      if (!res.ok || !body.doc) {
        throw new Error(body.errors?.[0]?.message ?? 'could not duplicate the template')
      }
      window.location.assign(`/admin/collections/meal-day-templates/${body.doc.id}`)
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
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
        <select
          value={member}
          onChange={(e) => setMember(e.target.value)}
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
          onChange={(e) => setDinner(e.target.value)}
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
            onChange={(e) => setWithGate(e.target.checked)}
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
