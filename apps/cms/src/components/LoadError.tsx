'use client'

import { Banner, Button } from '@payloadcms/ui'
import React from 'react'

/** "members, dinners, and foods", for a message that names what failed to load. */
export const listNames = (names: readonly string[]): string =>
  new Intl.ListFormat('en').format(names)

/** Says what failed to load, above content that stays as it was. */
export const LoadError: React.FC<{
  message: string
  onRetry: () => void
  testId: string
}> = ({ message, onRetry, testId }) => (
  <div role="alert" data-testid={testId}>
    <Banner type="error">
      <span style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
        {message}
        <Button buttonStyle="secondary" size="small" margin={false} onClick={onRetry}>
          Try again
        </Button>
      </span>
    </Banner>
  </div>
)
