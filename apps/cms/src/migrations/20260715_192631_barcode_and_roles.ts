import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_users_role" AS ENUM('admin', 'member');
  ALTER TABLE "users" ADD COLUMN "role" "enum_users_role" DEFAULT 'member';
  ALTER TABLE "foods" ADD COLUMN "barcode" varchar;
  CREATE UNIQUE INDEX "foods_barcode_idx" ON "foods" USING btree ("barcode");`)

  // On the install this ran on first, it also made one member an admin by email.
  // A new database has no member yet, so that matched nobody, and the first
  // admin comes from `"role": "admin"` in the seed's members.json.
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP INDEX "foods_barcode_idx";
  ALTER TABLE "users" DROP COLUMN "role";
  ALTER TABLE "foods" DROP COLUMN "barcode";
  DROP TYPE "public"."enum_users_role";`)
}
