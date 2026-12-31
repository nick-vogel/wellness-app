import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_foods_allergens_gluten" AS ENUM('contains', 'traces', 'absent', 'unknown');
  CREATE TYPE "public"."enum_foods_allergens_dairy" AS ENUM('contains', 'traces', 'absent', 'unknown');
  ALTER TABLE "foods" ADD COLUMN "allergens_gluten" "enum_foods_allergens_gluten" DEFAULT 'unknown';
  ALTER TABLE "foods" ADD COLUMN "allergens_dairy" "enum_foods_allergens_dairy" DEFAULT 'unknown';`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "foods" DROP COLUMN "allergens_gluten";
  ALTER TABLE "foods" DROP COLUMN "allergens_dairy";
  DROP TYPE "public"."enum_foods_allergens_gluten";
  DROP TYPE "public"."enum_foods_allergens_dairy";`)
}
