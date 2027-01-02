import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router'
import { act, cleanup, render } from '@testing-library/react'
import { createElement } from 'react'

const member = {
  id: 1,
  name: 'Sam',
  email: 'sam@example.com',
  passkeys: [],
  macroTargets: { calories: 2000, protein: 120, carbs: 200, fat: 70 },
  trackingMode: 'macros',
  weightTrackerEnabled: true,
  syncToken: { createdAt: null, lastSyncedAt: null },
}

/**
 * Renders one of the site's routes as a signed-in member sees it. The test plays the cms:
 *
 *   import { Route } from '@/routes/weight'
 *   vi.stubGlobal('fetch', async (url, init) => Response.json({ ... }))
 *   await openPage(Route, '/weight')
 *
 * A route with a parameter takes the address too: `openPage(Route, '/food/$comboId', { at: '/food/7' })`.
 */
export async function openPage(route, path, { at = path, me } = {}) {
  const root = createRootRoute({ beforeLoad: () => ({ me: { ...member, ...me } }) })
  const page = route.update({ id: path, path, getParentRoute: () => root })
  const router = createRouter({
    routeTree: root.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [at] }),
  })
  // Testing Library unmounts after each test only where `afterEach` is a global, and here it isn't.
  cleanup()
  await act(async () => {
    render(createElement(RouterProvider, { router }))
    await router.load()
  })
}
