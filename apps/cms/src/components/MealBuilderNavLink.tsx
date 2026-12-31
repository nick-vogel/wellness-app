'use client'

import { Link } from '@payloadcms/ui'
import { usePathname } from 'next/navigation'
import React from 'react'

// Adds the meal builder to the admin sidebar nav (registered via
// admin.components.afterNavLinks). A custom-path view does NOT appear in the nav
// on its own, so this renders a link styled like the collection nav links, with
// the active state when the builder route is open.
export const MealBuilderNavLink: React.FC = () => {
  const pathname = usePathname()
  const active = pathname?.startsWith('/admin/meal-builder')

  return (
    <Link
      className={`nav__link${active ? ' nav__link--active' : ''}`}
      href="/admin/meal-builder"
      id="nav-meal-builder"
    >
      <span className="nav__link-label">Meal builder</span>
    </Link>
  )
}
