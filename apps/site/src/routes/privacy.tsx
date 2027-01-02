import { createFileRoute } from '@tanstack/react-router'

import { fetchPrivacyHousehold } from '@/lib/privacy'

// Apple requires a privacy policy for any app that uses HealthKit, linked in
// the app and in App Store Connect (App Review Guidelines 5.1.1 and 5.1.3).
// It is public in __root.tsx so anyone can open it signed out.
export const Route = createFileRoute('/privacy')({
  loader: () => fetchPrivacyHousehold(),
  head: () => ({ meta: [{ title: 'Privacy policy' }] }),
  component: Privacy,
})

const sectionHeading = 'text-lg font-semibold text-indigo-900'
const paragraph = 'text-sm text-gray-700'

function Privacy() {
  const { members, operator, site } = Route.useLoaderData()
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-4 p-6">
      <h1 className="text-2xl font-bold text-indigo-900">Privacy policy</h1>
      <p className={paragraph}>Last updated 2 January 2027.</p>
      <p className={paragraph}>
        Wellness is a private app for {members}. Nobody else can sign up. It runs in a web browser
        and as an app for iPhone. This page says what the iPhone app reads from Apple Health, where
        it goes, and who can see it.
      </p>

      <h2 className={sectionHeading}>What the app reads from Apple Health</h2>
      <p className={paragraph}>
        With your permission, the iPhone app reads three kinds of data from Apple Health: your
        weight, your active energy, and your steps. It reads only these three, and it never writes
        anything to Apple Health.
      </p>

      <h2 className={sectionHeading}>The camera</h2>
      <p className={paragraph}>
        If you scan a barcode, Wellness asks to use your camera. The picture is read on your phone
        and is never saved or sent. Only the barcode number goes to Wellness, to look up the food.
      </p>

      <h2 className={sectionHeading}>Where it goes</h2>
      <p className={paragraph}>
        The app sends your weight readings, and daily totals of your active energy and steps, to
        your own account in Wellness at {site}. It syncs automatically in the background when new Health data arrives, and again when you open the app. It sends them over an
        encrypted connection, using a sync token that it creates when you connect Apple Health and
        that works only for sending this data. The data is stored in the Wellness database on a
        rented server that {operator} looks after.
      </p>
      <p className={paragraph}>
        Before each update to Wellness, an encrypted copy of the full Wellness database, your Health
        data included, is saved as a backup, so the update can be undone if it goes wrong. A full
        copy is also saved once a day. Both are kept in private storage at Cloudflare that only{' '}
        {operator} can open, and each is deleted after about a week.
      </p>
      <p className={paragraph}>
        On your iPhone, the app keeps your sync token in the iPhone Keychain, the cookie that keeps
        you signed in, markers of how far it has synced, the time of your last sync, and the name
        and member number of the account it syncs to. The name and number stay after you disconnect,
        until you connect another account or delete the app. The app keeps no copy of your Apple
        Health data and does not store it in iCloud.
      </p>

      <h2 className={sectionHeading}>Who can see it</h2>
      <p className={paragraph}>
        Only you. Your weight readings and your daily active energy and step totals are visible to you
        alone when you sign in to Wellness. No other member can see them, and neither can an admin
        account. The server is looked after by {operator}, who can reach the database and its backups
        directly, but Wellness itself shows your data to no one but you.
      </p>

      <h2 className={sectionHeading}>Nothing is shared</h2>
      <p className={paragraph}>
        Your data is not shared with anyone. Apart from the server and the backups described above,
        it goes nowhere. Wellness does not sell it or rent it, and does not use it for advertising or
        marketing. There are no ads, no analytics and no tracking in Wellness.
      </p>

      <h2 className={sectionHeading}>Keeping or deleting your data</h2>
      <p className={paragraph}>
        Your data stays in Wellness until you delete it. You can delete any weight reading in
        Wellness, and a later sync will not bring it back. You can also delete a daily total, but a
        later sync can bring it back while Apple Health still has data for that day. Deleting
        something in Apple Health does not always delete it from Wellness, so to remove it
        completely, delete it in Apple Health first, then in Wellness. To stop syncing, disconnect
        Apple Health on your Account page, turn off the app&apos;s access in Settings (Privacy &amp;
        Security, then Health, then Wellness), or delete the app. Stopping the sync does not delete
        what was already sent. A backup made before you deleted something still holds it until that
        backup is deleted, about a week later. To have all of your data removed, ask {operator}.
      </p>

      <h2 className={sectionHeading}>Questions</h2>
      <p className={paragraph}>Ask {operator}.</p>
    </main>
  )
}
