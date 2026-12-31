import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_users_tracking_mode" AS ENUM('macros', 'calories');
  ALTER TABLE "check_offs" ALTER COLUMN "meal_slot" DROP NOT NULL;
  ALTER TABLE "users" ADD COLUMN "tracking_mode" "enum_users_tracking_mode" DEFAULT 'macros';
  ALTER TABLE "member_days" ADD COLUMN "logged_complete" boolean DEFAULT false;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "check_offs" ALTER COLUMN "meal_slot" SET NOT NULL;
  ALTER TABLE "users" DROP COLUMN "tracking_mode";
  ALTER TABLE "member_days" DROP COLUMN "logged_complete";
  DROP TYPE "public"."enum_users_tracking_mode";`)
}
