import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "daily_health_totals" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"member_id" integer NOT NULL,
  	"date" varchar NOT NULL,
  	"active_energy_kcal" numeric,
  	"steps" numeric,
  	"time_zone" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "daily_health_totals_id" integer;
  ALTER TABLE "daily_health_totals" ADD CONSTRAINT "daily_health_totals_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "daily_health_totals_member_idx" ON "daily_health_totals" USING btree ("member_id");
  CREATE INDEX "daily_health_totals_date_idx" ON "daily_health_totals" USING btree ("date");
  CREATE INDEX "daily_health_totals_updated_at_idx" ON "daily_health_totals" USING btree ("updated_at");
  CREATE INDEX "daily_health_totals_created_at_idx" ON "daily_health_totals" USING btree ("created_at");
  CREATE UNIQUE INDEX "member_date_1_idx" ON "daily_health_totals" USING btree ("member_id","date");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_daily_health_totals_fk" FOREIGN KEY ("daily_health_totals_id") REFERENCES "public"."daily_health_totals"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_daily_health_totals_id_idx" ON "payload_locked_documents_rels" USING btree ("daily_health_totals_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_daily_health_totals_fk";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_daily_health_totals_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "daily_health_totals_id";
  ALTER TABLE IF EXISTS "daily_health_totals" DISABLE ROW LEVEL SECURITY;
  DROP TABLE IF EXISTS "daily_health_totals" CASCADE;`)
}
