import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "check_offs" ALTER COLUMN "food_id" DROP NOT NULL;
  ALTER TABLE "check_offs" ADD COLUMN "quick_calories" numeric;
  ALTER TABLE "check_offs" ADD COLUMN "quick_name" varchar;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "check_offs" ALTER COLUMN "food_id" SET NOT NULL;
  ALTER TABLE "check_offs" DROP COLUMN "quick_calories";
  ALTER TABLE "check_offs" DROP COLUMN "quick_name";`)
}
