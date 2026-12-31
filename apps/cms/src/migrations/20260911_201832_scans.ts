import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_scans_readings_gluten_status" AS ENUM('contains', 'traces', 'absent', 'unknown');
  CREATE TYPE "public"."enum_scans_readings_gluten_source" AS ENUM('tags', 'ingredients', 'none');
  CREATE TYPE "public"."enum_scans_readings_dairy_status" AS ENUM('contains', 'traces', 'absent', 'unknown');
  CREATE TYPE "public"."enum_scans_readings_dairy_source" AS ENUM('tags', 'ingredients', 'none');
  CREATE TABLE "scans" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"barcode" varchar NOT NULL,
  	"product_name" varchar,
  	"readings_gluten_status" "enum_scans_readings_gluten_status" DEFAULT 'unknown',
  	"readings_gluten_source" "enum_scans_readings_gluten_source" DEFAULT 'none',
  	"readings_gluten_matched" jsonb,
  	"readings_dairy_status" "enum_scans_readings_dairy_status" DEFAULT 'unknown',
  	"readings_dairy_source" "enum_scans_readings_dairy_source" DEFAULT 'none',
  	"readings_dairy_matched" jsonb,
  	"evidence_allergens_tags" jsonb,
  	"evidence_traces_tags" jsonb,
  	"macros_calories" numeric,
  	"macros_protein" numeric,
  	"macros_carbs" numeric,
  	"macros_fat" numeric,
  	"macros_fiber" numeric,
  	"macros_grams_per_serving" numeric,
  	"macros_serving_from_label" boolean DEFAULT false,
  	"raw" jsonb,
  	"member_id" integer NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "scans_id" integer;
  ALTER TABLE "scans" ADD CONSTRAINT "scans_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "scans_barcode_idx" ON "scans" USING btree ("barcode");
  CREATE INDEX "scans_member_idx" ON "scans" USING btree ("member_id");
  CREATE INDEX "scans_updated_at_idx" ON "scans" USING btree ("updated_at");
  CREATE INDEX "scans_created_at_idx" ON "scans" USING btree ("created_at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_scans_fk" FOREIGN KEY ("scans_id") REFERENCES "public"."scans"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_scans_id_idx" ON "payload_locked_documents_rels" USING btree ("scans_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "scans" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "scans" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT "payload_locked_documents_rels_scans_fk";
  
  DROP INDEX "payload_locked_documents_rels_scans_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "scans_id";
  DROP TYPE "public"."enum_scans_readings_gluten_status";
  DROP TYPE "public"."enum_scans_readings_gluten_source";
  DROP TYPE "public"."enum_scans_readings_dairy_status";
  DROP TYPE "public"."enum_scans_readings_dairy_source";`)
}
