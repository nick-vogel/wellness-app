'use client'

import { useFormFields } from '@payloadcms/ui'
import React from 'react'

// Shown only on the flagged gating food (admin.condition on the ui field):
// makes AC 7's derivation visible in data terms before Phase 3 builds the
// daily view. The question text comes from the food's CURRENT name in form
// state, so a rename updates the preview live.
export const GatingQuestionPreview: React.FC = () => {
  const name = useFormFields(([fields]) => fields?.name?.value as string | undefined)

  return (
    <div className="field-type" style={{ marginBottom: 'var(--base)' }}>
      <div style={{ fontWeight: 600, marginBottom: '0.25rem' }}>Daily view gate question</div>
      <div style={{ fontSize: '1.1rem' }}>Did you have {name || 'this food'} today?</div>
      <div style={{ fontSize: '0.75rem', opacity: 0.7, marginTop: '0.25rem' }}>
        Derived from this food&apos;s name because it carries the conditional flag.
      </div>
    </div>
  )
}
