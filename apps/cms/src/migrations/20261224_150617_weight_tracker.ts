import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_weight_readings_source" AS ENUM('manual', 'apple-health');
  CREATE TABLE "weight_readings" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"member_id" integer NOT NULL,
  	"recorded_at" timestamp(3) with time zone NOT NULL,
  	"weight_kg" numeric NOT NULL,
  	"source" "enum_weight_readings_source" DEFAULT 'manual' NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "users" ADD COLUMN "weight_tracker_enabled" boolean DEFAULT false;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "weight_readings_id" integer;
  ALTER TABLE "weight_readings" ADD CONSTRAINT "weight_readings_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "weight_readings_member_idx" ON "weight_readings" USING btree ("member_id");
  CREATE INDEX "weight_readings_recorded_at_idx" ON "weight_readings" USING btree ("recorded_at");
  CREATE INDEX "weight_readings_updated_at_idx" ON "weight_readings" USING btree ("updated_at");
  CREATE INDEX "weight_readings_created_at_idx" ON "weight_readings" USING btree ("created_at");
  CREATE UNIQUE INDEX "member_recordedAt_source_idx" ON "weight_readings" USING btree ("member_id","recorded_at","source");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_weight_readings_fk" FOREIGN KEY ("weight_readings_id") REFERENCES "public"."weight_readings"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_weight_readings_id_idx" ON "payload_locked_documents_rels" USING btree ("weight_readings_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // Rels teardown before the table drop: DROP TABLE ... CASCADE already
  // removes the FK, so a later bare DROP CONSTRAINT errors and rolls back
  // the down migration (same Payload generator bug as member_days_expand).
  await db.execute(sql`
   ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_weight_readings_fk";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_weight_readings_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "weight_readings_id";
  ALTER TABLE "users" DROP COLUMN IF EXISTS "weight_tracker_enabled";
  ALTER TABLE IF EXISTS "weight_readings" DISABLE ROW LEVEL SECURITY;
  DROP TABLE IF EXISTS "weight_readings" CASCADE;
  DROP TYPE IF EXISTS "public"."enum_weight_readings_source";`)
}
