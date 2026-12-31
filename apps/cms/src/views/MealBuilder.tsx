import { DefaultTemplate } from '@payloadcms/next/templates'
import { Gutter } from '@payloadcms/ui'
import { redirect } from 'next/navigation'
import type { AdminViewServerProps } from 'payload'
import React from 'react'

import { MealBuilderClient } from '../components/MealBuilderClient'

// The meal-day-template builder: a dedicated admin route (Phase 1). This server
// component threads the initPageResult into DefaultTemplate so the builder
// inherits the admin shell (nav, theme), then renders the client grid inside a
// Gutter. Registered as a string-referenced custom view with its own path in
// payload.config.ts.
//
// Step 1 renders only a heading. The client grid (MealBuilderClient) is wired in
// later steps.
export function MealBuilder({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { locale, permissions, redirectTo, req, visibleEntities } = initPageResult

  // A custom-PATH admin view's component runs even for an unauthenticated
  // visitor (unlike the built-in collection/dashboard views, which redirect
  // before their component ever renders). Without this guard, DefaultTemplate
  // would render the full admin shell - nav, logout link - to a signed-out
  // visitor. So enforce it here: no user means the admin login, exactly like any
  // other admin route. Caught by the AC 1 e2e, which a type check could not see.
  if (!req.user) {
    redirect(redirectTo || '/admin/login')
  }

  return (
    <DefaultTemplate
      i18n={req.i18n}
      locale={locale}
      params={params}
      payload={req.payload}
      permissions={permissions}
      req={req}
      searchParams={searchParams}
      user={req.user ?? undefined}
      visibleEntities={visibleEntities}
    >
      <Gutter>
        <h1>Meal builder</h1>
        <MealBuilderClient />
      </Gutter>
    </DefaultTemplate>
  )
}
