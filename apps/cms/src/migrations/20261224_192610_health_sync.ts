import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "weight_reading_deletions" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"member_id" integer NOT NULL,
  	"recorded_at" timestamp(3) with time zone NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "users" ADD COLUMN "sync_token_token_hash" varchar;
  ALTER TABLE "users" ADD COLUMN "sync_token_created_at" timestamp(3) with time zone;
  ALTER TABLE "users" ADD COLUMN "sync_token_last_synced_at" timestamp(3) with time zone;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "weight_reading_deletions_id" integer;
  ALTER TABLE "weight_reading_deletions" ADD CONSTRAINT "weight_reading_deletions_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "weight_reading_deletions_member_idx" ON "weight_reading_deletions" USING btree ("member_id");
  CREATE INDEX "weight_reading_deletions_updated_at_idx" ON "weight_reading_deletions" USING btree ("updated_at");
  CREATE INDEX "weight_reading_deletions_created_at_idx" ON "weight_reading_deletions" USING btree ("created_at");
  CREATE UNIQUE INDEX "member_recordedAt_idx" ON "weight_reading_deletions" USING btree ("member_id","recorded_at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_weight_reading_deletions_fk" FOREIGN KEY ("weight_reading_deletions_id") REFERENCES "public"."weight_reading_deletions"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "users_sync_token_sync_token_token_hash_idx" ON "users" USING btree ("sync_token_token_hash");
  CREATE INDEX "payload_locked_documents_rels_weight_reading_deletions_i_idx" ON "payload_locked_documents_rels" USING btree ("weight_reading_deletions_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_weight_reading_deletions_fk";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_weight_reading_deletions_i_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN IF EXISTS "weight_reading_deletions_id";
  DROP INDEX IF EXISTS "users_sync_token_sync_token_token_hash_idx";
  ALTER TABLE "users" DROP COLUMN IF EXISTS "sync_token_token_hash";
  ALTER TABLE "users" DROP COLUMN IF EXISTS "sync_token_created_at";
  ALTER TABLE "users" DROP COLUMN IF EXISTS "sync_token_last_synced_at";
  ALTER TABLE IF EXISTS "weight_reading_deletions" DISABLE ROW LEVEL SECURITY;
  DROP TABLE IF EXISTS "weight_reading_deletions" CASCADE;`)
}
