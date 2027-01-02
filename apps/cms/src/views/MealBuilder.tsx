import { DefaultTemplate } from '@payloadcms/next/templates'
import { Gutter } from '@payloadcms/ui'
import { redirect } from 'next/navigation'
import type { AdminViewServerProps } from 'payload'
import React from 'react'

import { MealBuilderClient } from '../components/MealBuilderClient'

// The meal-day-template builder: a dedicated admin route. This server
// component threads the initPageResult into DefaultTemplate so the builder
// inherits the admin shell (nav, theme), then renders the client grid inside a
// Gutter. Registered as a string-referenced custom view with its own path in
// payload.config.ts.
export function MealBuilder({ initPageResult, params, searchParams }: AdminViewServerProps) {
  const { locale, permissions, req, visibleEntities } = initPageResult

  // A custom-PATH admin view's component runs even for an unauthenticated
  // visitor (unlike the built-in collection/dashboard views, which redirect
  // before their component ever renders). Without this guard, DefaultTemplate
  // would render the full admin shell - nav, logout link - to a signed-out
  // visitor. So enforce it here: no user means the admin login, which comes back
  // here after sign-in, exactly like any other admin route.
  if (!req.user) {
    redirect('/admin/login?redirect=/admin/meal-builder')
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
      user={req.user}
      visibleEntities={visibleEntities}
    >
      <Gutter>
        <h1>Meal builder</h1>
        <MealBuilderClient />
      </Gutter>
    </DefaultTemplate>
  )
}
