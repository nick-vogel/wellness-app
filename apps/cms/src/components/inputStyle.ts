import type { CSSProperties } from 'react'

/** A plain input or select in the builder, drawn like Payload's own fields. */
export const inputStyle: CSSProperties = {
  width: '100%',
  padding: '0.5rem',
  border: '1px solid var(--theme-elevation-150)',
  borderRadius: '3px',
  background: 'var(--theme-input-bg, var(--theme-elevation-0))',
  color: 'var(--theme-elevation-800)',
}
