import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_member_days_gate_answer" AS ENUM('yes', 'no');
  CREATE TYPE "public"."enum_member_days_generated_for_gate_answer" AS ENUM('yes', 'no');
  CREATE TABLE "member_days" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"member_id" integer NOT NULL,
  	"date" varchar NOT NULL,
  	"dinner_id" integer,
  	"gate_answer" "enum_member_days_gate_answer",
  	"generated_for_dinner_id" integer,
  	"generated_for_gate_answer" "enum_member_days_generated_for_gate_answer",
  	"generated_for_generated" boolean DEFAULT false,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "member_days_id" integer;
  ALTER TABLE "member_days" ADD CONSTRAINT "member_days_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "member_days" ADD CONSTRAINT "member_days_dinner_id_dinners_id_fk" FOREIGN KEY ("dinner_id") REFERENCES "public"."dinners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "member_days" ADD CONSTRAINT "member_days_generated_for_dinner_id_dinners_id_fk" FOREIGN KEY ("generated_for_dinner_id") REFERENCES "public"."dinners"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "member_days_member_idx" ON "member_days" USING btree ("member_id");
  CREATE INDEX "member_days_date_idx" ON "member_days" USING btree ("date");
  CREATE INDEX "member_days_dinner_idx" ON "member_days" USING btree ("dinner_id");
  CREATE INDEX "member_days_generated_for_generated_for_dinner_idx" ON "member_days" USING btree ("generated_for_dinner_id");
  CREATE INDEX "member_days_updated_at_idx" ON "member_days" USING btree ("updated_at");
  CREATE INDEX "member_days_created_at_idx" ON "member_days" USING btree ("created_at");
  CREATE UNIQUE INDEX "member_date_idx" ON "member_days" USING btree ("member_id","date");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_member_days_fk" FOREIGN KEY ("member_days_id") REFERENCES "public"."member_days"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_member_days_id_idx" ON "payload_locked_documents_rels" USING btree ("member_days_id");`)

  // Backfill (spec AC 8): every existing household-day fans out to one
  // member-day per member, carrying the shared answers; a member whose
  // generations entry existed gets their stamp copied so the first
  // post-deploy load performs no regeneration. Raw SQL on purpose - no
  // Payload Local API, no hooks, no access control (the member-pinning hook
  // requires a req.user that migrations do not have). Enum values are
  // identical across the old and new types but the TYPES differ, hence the
  // ::text casts.
  await db.execute(sql`
   INSERT INTO "member_days" (
     "member_id", "date", "dinner_id", "gate_answer",
     "generated_for_dinner_id", "generated_for_gate_answer", "generated_for_generated",
     "updated_at", "created_at"
   )
   SELECT
     u."id", hd."date", hd."dinner_id",
     hd."gate_answer"::text::"enum_member_days_gate_answer",
     g."dinner_id",
     g."gate_answer"::text::"enum_member_days_generated_for_gate_answer",
     (g."id" IS NOT NULL),
     hd."updated_at", hd."created_at"
   FROM "household_days" hd
   CROSS JOIN "users" u
   LEFT JOIN "household_days_generations" g
     ON g."_parent_id" = hd."id" AND g."member_id" = u."id"
   ON CONFLICT DO NOTHING;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // Rels teardown BEFORE the table drop: DROP TABLE ... CASCADE already
  // removes the FK, so a later bare DROP CONSTRAINT would error and abort
  // the down migration partway. IF EXISTS keeps each step re-runnable.
  await db.execute(sql`
   ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_member_days_fk";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_member_days_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "member_days_id";
  ALTER TABLE "member_days" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "member_days" CASCADE;
  DROP TYPE "public"."enum_member_days_gate_answer";
  DROP TYPE "public"."enum_member_days_generated_for_gate_answer";`)
}
