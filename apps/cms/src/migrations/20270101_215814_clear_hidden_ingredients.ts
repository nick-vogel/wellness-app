import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

// Deletes stored data (wellness#201, approved by Alex on 2027-01-01): the
// components of foods that are plain, and the combo overrides on day rows whose
// food is plain. No total reads either one, and only the admin's day row page
// shows an override, but each one refuses the delete of a food it names. A day
// row with no food keeps its override, because nothing says whether its food
// was a combo.
export async function up({ db }: MigrateUpArgs): Promise<void> {
  // The old server still takes saves while this runs. Each delete must go by
  // what a save in flight leaves behind, so this waits for it and holds the
  // next one. Reads and day rows carry on. It locks the table, because a bulk
  // edit takes many foods in an order the caller picks: row locks could deadlock.
  // New food saves queue behind it, so it gives up rather than wait for good.
  await db.execute(sql`SET LOCAL lock_timeout = '1min'`)
  await db.execute(sql`LOCK TABLE "foods" IN SHARE ROW EXCLUSIVE MODE`)

  // A null is_combo is a plain food everywhere in the code.
  await db.execute(sql`
   DELETE FROM "foods_components" c
   USING "foods" f
   WHERE f."id" = c."_parent_id" AND f."is_combo" IS NOT TRUE`)
  await db.execute(sql`
   DELETE FROM "check_offs_combo_override" o
   USING "check_offs" r, "foods" f
   WHERE r."id" = o."_parent_id" AND f."id" = r."food_id" AND f."is_combo" IS NOT TRUE`)
}

// The deleted rows can't come back: nothing kept a copy. The only way back is
// the database backup that the deploy takes before it migrates, which
// build-and-deploy.yml keeps for 7 days. This does not throw, so that the
// migrations before it can still be taken down.
export async function down({ payload }: MigrateDownArgs): Promise<void> {
  payload.logger.warn(
    'clear_hidden_ingredients has no way back: the ingredients it deleted are only in the backup from before the migration.',
  )
}
