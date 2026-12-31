import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_users_role" AS ENUM('admin', 'member');
  ALTER TABLE "users" ADD COLUMN "role" "enum_users_role" DEFAULT 'member';
  ALTER TABLE "foods" ADD COLUMN "barcode" varchar;
  CREATE UNIQUE INDEX "foods_barcode_idx" ON "foods" USING btree ("barcode");`)

  // Bootstrap the first admin: the role field is admin-writable only, so no
  // account could ever grant the first one through the API. Same hard-coded
  // household email the seed uses; on a fresh database (CI's chain check, a
  // new install) this matches zero rows and is a no-op.
  await db.execute(sql`
   UPDATE "users" SET "role" = 'admin' WHERE "email" = 'alex@example.com';`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP INDEX "foods_barcode_idx";
  ALTER TABLE "users" DROP COLUMN "role";
  ALTER TABLE "foods" DROP COLUMN "barcode";
  DROP TYPE "public"."enum_users_role";`)
}
