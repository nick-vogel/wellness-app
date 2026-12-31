import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  // Reordered from the generated SQL (same generator bug the expand's down()
  // had): DROP TABLE household_days CASCADE already removes the FK living on
  // payload_locked_documents_rels, so the generated bare DROP CONSTRAINT
  // afterwards errors and aborts the migration. Locked-documents teardown
  // runs FIRST. EVERY statement is IF EXISTS (review finding): the
  // 2026-07-11 dev-push incident ran against prod with a config that would
  // have proposed exactly these drops, so prod's household objects cannot be
  // assumed present - a bare DROP hitting a missing object would abort the
  // migrate job and block the release. Verified against a fresh test DB.
  await db.execute(sql`
   ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_household_days_fk";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_household_days_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "household_days_id";
  DROP TABLE IF EXISTS "household_days_generations" CASCADE;
  DROP TABLE IF EXISTS "household_days" CASCADE;
  DROP TYPE IF EXISTS "public"."enum_household_days_generations_gate_answer";
  DROP TYPE IF EXISTS "public"."enum_household_days_gate_answer";`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_household_days_generations_gate_answer" AS ENUM('yes', 'no');
  CREATE TYPE "public"."enum_household_days_gate_answer" AS ENUM('yes', 'no');
  CREATE TABLE "household_days_generations" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"member_id" integer NOT NULL,
  	"dinner_id" integer,
  	"gate_answer" "enum_household_days_generations_gate_answer"
  );
  
  CREATE TABLE "household_days" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"date" varchar NOT NULL,
  	"dinner_id" integer,
  	"gate_answer" "enum_household_days_gate_answer",
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "household_days_id" integer;
  ALTER TABLE "household_days_generations" ADD CONSTRAINT "household_days_generations_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "household_days_generations" ADD CONSTRAINT "household_days_generations_dinner_id_dinners_id_fk" FOREIGN KEY ("dinner_id") REFERENCES "public"."dinners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "household_days_generations" ADD CONSTRAINT "household_days_generations_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."household_days"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "household_days" ADD CONSTRAINT "household_days_dinner_id_dinners_id_fk" FOREIGN KEY ("dinner_id") REFERENCES "public"."dinners"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "household_days_generations_order_idx" ON "household_days_generations" USING btree ("_order");
  CREATE INDEX "household_days_generations_parent_id_idx" ON "household_days_generations" USING btree ("_parent_id");
  CREATE INDEX "household_days_generations_member_idx" ON "household_days_generations" USING btree ("member_id");
  CREATE INDEX "household_days_generations_dinner_idx" ON "household_days_generations" USING btree ("dinner_id");
  CREATE UNIQUE INDEX "household_days_date_idx" ON "household_days" USING btree ("date");
  CREATE INDEX "household_days_dinner_idx" ON "household_days" USING btree ("dinner_id");
  CREATE INDEX "household_days_updated_at_idx" ON "household_days" USING btree ("updated_at");
  CREATE INDEX "household_days_created_at_idx" ON "household_days" USING btree ("created_at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_household_days_fk" FOREIGN KEY ("household_days_id") REFERENCES "public"."household_days"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_household_days_id_idx" ON "payload_locked_documents_rels" USING btree ("household_days_id");`)
}
