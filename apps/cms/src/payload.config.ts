import { postgresAdapter } from '@payloadcms/db-postgres'
import path from 'path'
import { buildConfig } from 'payload'
import { fileURLToPath } from 'url'

import { CheckOffs } from './collections/CheckOffs'
import { DailyHealthTotals } from './collections/DailyHealthTotals'
import { Dinners } from './collections/Dinners'
import { ExerciseCategories } from './collections/ExerciseCategories'
import { Exercises } from './collections/Exercises'
import { Foods } from './collections/Foods'
import { MemberDays } from './collections/MemberDays'
import { MealDayTemplates } from './collections/MealDayTemplates'
import { Scans } from './collections/Scans'
import { SessionLogs } from './collections/SessionLogs'
import { Users } from './collections/Users'
import { WeekPrograms } from './collections/WeekPrograms'
import { WeightReadingDeletions } from './collections/WeightReadingDeletions'
import { WeightReadings } from './collections/WeightReadings'
import { WorkoutDayTemplates } from './collections/WorkoutDayTemplates'
import { calorieSuggestionEndpoints } from './endpoints/calorieSuggestion'
import { dailyEndpoints } from './endpoints/daily'
import { healthSyncEndpoints } from './endpoints/healthSync'
import { scanEndpoints } from './endpoints/scan'
import { weightEndpoints } from './endpoints/weight'
import { HouseholdSettings } from './globals/HouseholdSettings'
import { allowDrizzlePush } from './lib/push-guard'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

// Dev runs the site (3000) and cms (3001) on separate origins; the browser
// ceremony fetches hit the cms cross-origin with credentials. Same-origin in
// prod (Traefik path routing), so these lists collapse to one entry there.
const siteUrl = process.env.PUBLIC_SITE_URL || 'http://localhost:3000'
const cmsUrl = process.env.PUBLIC_CMS_URL || 'http://localhost:3001'
const appOrigins = [...new Set([siteUrl, cmsUrl])]

export default buildConfig({
  cors: appOrigins,
  csrf: appOrigins,
  admin: {
    user: Users.slug,
    components: {
      // Adds the meal builder to the sidebar nav (a custom-path view is not
      // listed automatically).
      afterNavLinks: ['/components/MealBuilderNavLink#MealBuilderNavLink'],
      views: {
        // Replaces the built-in email/password login (dead weight with
        // disableLocalStrategy) with the passkey ceremony. String-referenced
        // per convention. Fallback if this named slot ever misbehaves:
        // register the view at /passkey-login + admin.routes.login.
        login: {
          Component: '/components/PasskeyLoginView#PasskeyLoginView',
        },
        // The meal-day-template builder: a dedicated custom route (NOT a slot
        // override), so it needs `path`. String-referenced per convention.
        mealBuilder: {
          Component: '/views/MealBuilder#MealBuilder',
          path: '/meal-builder',
        },
      },
    },
    importMap: {
      baseDir: path.resolve(dirname),
    },
  },
  collections: [
    Users,
    Foods,
    Dinners,
    MealDayTemplates,
    MemberDays,
    CheckOffs,
    ExerciseCategories,
    Exercises,
    WorkoutDayTemplates,
    WeekPrograms,
    SessionLogs,
    Scans,
    WeightReadings,
    WeightReadingDeletions,
    DailyHealthTotals,
  ],
  globals: [HouseholdSettings],
  endpoints: [
    ...dailyEndpoints,
    ...calorieSuggestionEndpoints,
    ...scanEndpoints,
    ...weightEndpoints,
    ...healthSyncEndpoints,
  ],
  secret: process.env.PAYLOAD_SECRET || '',
  typescript: {
    outputFile: path.resolve(dirname, 'payload-types.ts'),
  },
  db: postgresAdapter({
    pool: {
      connectionString: process.env.DATABASE_URL || '',
    },
    // Dev and tests: drizzle pushes schema directly for fast iteration.
    // Prod: schema changes go through committed SQL migration files; push
    // off so CI's `payload migrate` is the only schema writer. The host guard is a second lock on the same door - see
    // lib/push-guard.ts for the incident history and the unit test pinning
    // its behavior.
    push: allowDrizzlePush(process.env.NODE_ENV, process.env.DATABASE_URL),
    migrationDir: path.resolve(dirname, 'migrations'),
  }),
})
