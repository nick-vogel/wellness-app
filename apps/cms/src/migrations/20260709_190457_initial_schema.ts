import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_meal_day_templates_rows_meal_slot" AS ENUM('1', '2', '3', '4', '5', '6');
  CREATE TYPE "public"."enum_household_days_generations_gate_answer" AS ENUM('yes', 'no');
  CREATE TYPE "public"."enum_household_days_gate_answer" AS ENUM('yes', 'no');
  CREATE TYPE "public"."enum_check_offs_meal_slot" AS ENUM('1', '2', '3', '4', '5', '6');
  CREATE TYPE "public"."enum_exercises_kind" AS ENUM('strength', 'cardio');
  CREATE TYPE "public"."enum_household_settings_timezone" AS ENUM('Pacific/Midway', 'Pacific/Niue', 'Pacific/Honolulu', 'Pacific/Rarotonga', 'America/Anchorage', 'Pacific/Gambier', 'America/Los_Angeles', 'America/Tijuana', 'America/Denver', 'America/Phoenix', 'America/Chicago', 'America/Guatemala', 'America/New_York', 'America/Bogota', 'America/Caracas', 'America/Santiago', 'America/Buenos_Aires', 'America/Sao_Paulo', 'Atlantic/South_Georgia', 'Atlantic/Azores', 'Atlantic/Cape_Verde', 'Europe/London', 'Europe/Berlin', 'Africa/Lagos', 'Europe/Athens', 'Africa/Cairo', 'Europe/Moscow', 'Asia/Riyadh', 'Asia/Dubai', 'Asia/Baku', 'Asia/Karachi', 'Asia/Tashkent', 'Asia/Calcutta', 'Asia/Dhaka', 'Asia/Almaty', 'Asia/Jakarta', 'Asia/Bangkok', 'Asia/Shanghai', 'Asia/Singapore', 'Asia/Tokyo', 'Asia/Seoul', 'Australia/Brisbane', 'Australia/Sydney', 'Pacific/Guam', 'Pacific/Noumea', 'Pacific/Auckland', 'Pacific/Fiji');
  CREATE TABLE "users_sessions" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"created_at" timestamp(3) with time zone,
  	"expires_at" timestamp(3) with time zone NOT NULL
  );
  
  CREATE TABLE "users_passkeys" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"credential_id" varchar NOT NULL,
  	"public_key" varchar NOT NULL,
  	"counter" numeric DEFAULT 0 NOT NULL,
  	"transports" jsonb,
  	"device_name" varchar,
  	"created_at" timestamp(3) with time zone
  );
  
  CREATE TABLE "users" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"email" varchar NOT NULL,
  	"macro_targets_calories" numeric,
  	"macro_targets_protein" numeric,
  	"macro_targets_carbs" numeric,
  	"macro_targets_fat" numeric,
  	"enrollment_token_hash" varchar,
  	"enrollment_token_expires_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "foods_components" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"food_id" integer,
  	"qty" numeric
  );
  
  CREATE TABLE "foods" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"unit_note" varchar,
  	"is_combo" boolean DEFAULT false,
  	"macros_calories" numeric,
  	"macros_protein" numeric,
  	"macros_carbs" numeric,
  	"macros_fat" numeric,
  	"macros_fiber" numeric,
  	"is_gating_food" boolean DEFAULT false,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "dinners" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "meal_day_templates_rows" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"meal_slot" "enum_meal_day_templates_rows_meal_slot" NOT NULL,
  	"food_id" integer NOT NULL,
  	"qty" numeric NOT NULL
  );
  
  CREATE TABLE "meal_day_templates" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"title" varchar,
  	"member_id" integer NOT NULL,
  	"dinner_id" integer NOT NULL,
  	"with_gate" boolean DEFAULT false,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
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
  
  CREATE TABLE "check_offs_combo_override" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"food_id" integer NOT NULL,
  	"qty" numeric NOT NULL
  );
  
  CREATE TABLE "check_offs" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"member_id" integer NOT NULL,
  	"date" varchar NOT NULL,
  	"meal_slot" "enum_check_offs_meal_slot" NOT NULL,
  	"food_id" integer NOT NULL,
  	"qty" numeric NOT NULL,
  	"checked" boolean DEFAULT false,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "exercise_categories" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "exercises" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"category_id" integer NOT NULL,
  	"kind" "enum_exercises_kind" DEFAULT 'strength',
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "workout_day_templates_exercises" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"exercise_id" integer NOT NULL
  );
  
  CREATE TABLE "workout_day_templates" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "week_programs_days" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"day_id" integer NOT NULL
  );
  
  CREATE TABLE "week_programs" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar NOT NULL,
  	"scheme_sets" numeric NOT NULL,
  	"scheme_reps" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "session_logs_entries_sets" (
  	"_order" integer NOT NULL,
  	"_parent_id" varchar NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"reps" numeric NOT NULL,
  	"weight" numeric NOT NULL
  );
  
  CREATE TABLE "session_logs_entries" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"exercise_id" integer NOT NULL,
  	"distance" numeric,
  	"duration_seconds" numeric
  );
  
  CREATE TABLE "session_logs" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"member_id" integer NOT NULL,
  	"date" varchar,
  	"program_id" integer,
  	"program_day_id" integer,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload_kv" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"key" varchar NOT NULL,
  	"data" jsonb NOT NULL
  );
  
  CREATE TABLE "payload_locked_documents" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"global_slug" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload_locked_documents_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" integer,
  	"foods_id" integer,
  	"dinners_id" integer,
  	"meal_day_templates_id" integer,
  	"household_days_id" integer,
  	"check_offs_id" integer,
  	"exercise_categories_id" integer,
  	"exercises_id" integer,
  	"workout_day_templates_id" integer,
  	"week_programs_id" integer,
  	"session_logs_id" integer
  );
  
  CREATE TABLE "payload_preferences" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"key" varchar,
  	"value" jsonb,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "payload_preferences_rels" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"order" integer,
  	"parent_id" integer NOT NULL,
  	"path" varchar NOT NULL,
  	"users_id" integer
  );
  
  CREATE TABLE "payload_migrations" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"name" varchar,
  	"batch" numeric,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "household_settings" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"timezone" "enum_household_settings_timezone" DEFAULT 'America/New_York' NOT NULL,
  	"updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone
  );
  
  ALTER TABLE "users_sessions" ADD CONSTRAINT "users_sessions_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "users_passkeys" ADD CONSTRAINT "users_passkeys_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "foods_components" ADD CONSTRAINT "foods_components_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "foods_components" ADD CONSTRAINT "foods_components_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "meal_day_templates_rows" ADD CONSTRAINT "meal_day_templates_rows_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "meal_day_templates_rows" ADD CONSTRAINT "meal_day_templates_rows_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."meal_day_templates"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "meal_day_templates" ADD CONSTRAINT "meal_day_templates_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "meal_day_templates" ADD CONSTRAINT "meal_day_templates_dinner_id_dinners_id_fk" FOREIGN KEY ("dinner_id") REFERENCES "public"."dinners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "household_days_generations" ADD CONSTRAINT "household_days_generations_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "household_days_generations" ADD CONSTRAINT "household_days_generations_dinner_id_dinners_id_fk" FOREIGN KEY ("dinner_id") REFERENCES "public"."dinners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "household_days_generations" ADD CONSTRAINT "household_days_generations_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."household_days"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "household_days" ADD CONSTRAINT "household_days_dinner_id_dinners_id_fk" FOREIGN KEY ("dinner_id") REFERENCES "public"."dinners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "check_offs_combo_override" ADD CONSTRAINT "check_offs_combo_override_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "check_offs_combo_override" ADD CONSTRAINT "check_offs_combo_override_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."check_offs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "check_offs" ADD CONSTRAINT "check_offs_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "check_offs" ADD CONSTRAINT "check_offs_food_id_foods_id_fk" FOREIGN KEY ("food_id") REFERENCES "public"."foods"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "exercises" ADD CONSTRAINT "exercises_category_id_exercise_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."exercise_categories"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "workout_day_templates_exercises" ADD CONSTRAINT "workout_day_templates_exercises_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "workout_day_templates_exercises" ADD CONSTRAINT "workout_day_templates_exercises_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."workout_day_templates"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "week_programs_days" ADD CONSTRAINT "week_programs_days_day_id_workout_day_templates_id_fk" FOREIGN KEY ("day_id") REFERENCES "public"."workout_day_templates"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "week_programs_days" ADD CONSTRAINT "week_programs_days_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."week_programs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "session_logs_entries_sets" ADD CONSTRAINT "session_logs_entries_sets_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."session_logs_entries"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "session_logs_entries" ADD CONSTRAINT "session_logs_entries_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "session_logs_entries" ADD CONSTRAINT "session_logs_entries_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."session_logs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "session_logs" ADD CONSTRAINT "session_logs_member_id_users_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "session_logs" ADD CONSTRAINT "session_logs_program_id_week_programs_id_fk" FOREIGN KEY ("program_id") REFERENCES "public"."week_programs"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "session_logs" ADD CONSTRAINT "session_logs_program_day_id_workout_day_templates_id_fk" FOREIGN KEY ("program_day_id") REFERENCES "public"."workout_day_templates"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_locked_documents"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_foods_fk" FOREIGN KEY ("foods_id") REFERENCES "public"."foods"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_dinners_fk" FOREIGN KEY ("dinners_id") REFERENCES "public"."dinners"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_meal_day_templates_fk" FOREIGN KEY ("meal_day_templates_id") REFERENCES "public"."meal_day_templates"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_household_days_fk" FOREIGN KEY ("household_days_id") REFERENCES "public"."household_days"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_check_offs_fk" FOREIGN KEY ("check_offs_id") REFERENCES "public"."check_offs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_exercise_categories_fk" FOREIGN KEY ("exercise_categories_id") REFERENCES "public"."exercise_categories"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_exercises_fk" FOREIGN KEY ("exercises_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_workout_day_templates_fk" FOREIGN KEY ("workout_day_templates_id") REFERENCES "public"."workout_day_templates"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_week_programs_fk" FOREIGN KEY ("week_programs_id") REFERENCES "public"."week_programs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_session_logs_fk" FOREIGN KEY ("session_logs_id") REFERENCES "public"."session_logs"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_parent_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."payload_preferences"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_users_fk" FOREIGN KEY ("users_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "users_sessions_order_idx" ON "users_sessions" USING btree ("_order");
  CREATE INDEX "users_sessions_parent_id_idx" ON "users_sessions" USING btree ("_parent_id");
  CREATE INDEX "users_passkeys_order_idx" ON "users_passkeys" USING btree ("_order");
  CREATE INDEX "users_passkeys_parent_id_idx" ON "users_passkeys" USING btree ("_parent_id");
  CREATE UNIQUE INDEX "users_passkeys_credential_id_idx" ON "users_passkeys" USING btree ("credential_id");
  CREATE UNIQUE INDEX "users_email_idx" ON "users" USING btree ("email");
  CREATE INDEX "users_enrollment_enrollment_token_hash_idx" ON "users" USING btree ("enrollment_token_hash");
  CREATE INDEX "users_updated_at_idx" ON "users" USING btree ("updated_at");
  CREATE INDEX "users_created_at_idx" ON "users" USING btree ("created_at");
  CREATE INDEX "foods_components_order_idx" ON "foods_components" USING btree ("_order");
  CREATE INDEX "foods_components_parent_id_idx" ON "foods_components" USING btree ("_parent_id");
  CREATE INDEX "foods_components_food_idx" ON "foods_components" USING btree ("food_id");
  CREATE UNIQUE INDEX "foods_name_idx" ON "foods" USING btree ("name");
  CREATE INDEX "foods_updated_at_idx" ON "foods" USING btree ("updated_at");
  CREATE INDEX "foods_created_at_idx" ON "foods" USING btree ("created_at");
  CREATE UNIQUE INDEX "dinners_name_idx" ON "dinners" USING btree ("name");
  CREATE INDEX "dinners_updated_at_idx" ON "dinners" USING btree ("updated_at");
  CREATE INDEX "dinners_created_at_idx" ON "dinners" USING btree ("created_at");
  CREATE INDEX "meal_day_templates_rows_order_idx" ON "meal_day_templates_rows" USING btree ("_order");
  CREATE INDEX "meal_day_templates_rows_parent_id_idx" ON "meal_day_templates_rows" USING btree ("_parent_id");
  CREATE INDEX "meal_day_templates_rows_food_idx" ON "meal_day_templates_rows" USING btree ("food_id");
  CREATE INDEX "meal_day_templates_member_idx" ON "meal_day_templates" USING btree ("member_id");
  CREATE INDEX "meal_day_templates_dinner_idx" ON "meal_day_templates" USING btree ("dinner_id");
  CREATE INDEX "meal_day_templates_updated_at_idx" ON "meal_day_templates" USING btree ("updated_at");
  CREATE INDEX "meal_day_templates_created_at_idx" ON "meal_day_templates" USING btree ("created_at");
  CREATE INDEX "household_days_generations_order_idx" ON "household_days_generations" USING btree ("_order");
  CREATE INDEX "household_days_generations_parent_id_idx" ON "household_days_generations" USING btree ("_parent_id");
  CREATE INDEX "household_days_generations_member_idx" ON "household_days_generations" USING btree ("member_id");
  CREATE INDEX "household_days_generations_dinner_idx" ON "household_days_generations" USING btree ("dinner_id");
  CREATE UNIQUE INDEX "household_days_date_idx" ON "household_days" USING btree ("date");
  CREATE INDEX "household_days_dinner_idx" ON "household_days" USING btree ("dinner_id");
  CREATE INDEX "household_days_updated_at_idx" ON "household_days" USING btree ("updated_at");
  CREATE INDEX "household_days_created_at_idx" ON "household_days" USING btree ("created_at");
  CREATE INDEX "check_offs_combo_override_order_idx" ON "check_offs_combo_override" USING btree ("_order");
  CREATE INDEX "check_offs_combo_override_parent_id_idx" ON "check_offs_combo_override" USING btree ("_parent_id");
  CREATE INDEX "check_offs_combo_override_food_idx" ON "check_offs_combo_override" USING btree ("food_id");
  CREATE INDEX "check_offs_member_idx" ON "check_offs" USING btree ("member_id");
  CREATE INDEX "check_offs_date_idx" ON "check_offs" USING btree ("date");
  CREATE INDEX "check_offs_food_idx" ON "check_offs" USING btree ("food_id");
  CREATE INDEX "check_offs_updated_at_idx" ON "check_offs" USING btree ("updated_at");
  CREATE INDEX "check_offs_created_at_idx" ON "check_offs" USING btree ("created_at");
  CREATE UNIQUE INDEX "member_date_mealSlot_food_idx" ON "check_offs" USING btree ("member_id","date","meal_slot","food_id");
  CREATE UNIQUE INDEX "exercise_categories_name_idx" ON "exercise_categories" USING btree ("name");
  CREATE INDEX "exercise_categories_updated_at_idx" ON "exercise_categories" USING btree ("updated_at");
  CREATE INDEX "exercise_categories_created_at_idx" ON "exercise_categories" USING btree ("created_at");
  CREATE UNIQUE INDEX "exercises_name_idx" ON "exercises" USING btree ("name");
  CREATE INDEX "exercises_category_idx" ON "exercises" USING btree ("category_id");
  CREATE INDEX "exercises_updated_at_idx" ON "exercises" USING btree ("updated_at");
  CREATE INDEX "exercises_created_at_idx" ON "exercises" USING btree ("created_at");
  CREATE INDEX "workout_day_templates_exercises_order_idx" ON "workout_day_templates_exercises" USING btree ("_order");
  CREATE INDEX "workout_day_templates_exercises_parent_id_idx" ON "workout_day_templates_exercises" USING btree ("_parent_id");
  CREATE INDEX "workout_day_templates_exercises_exercise_idx" ON "workout_day_templates_exercises" USING btree ("exercise_id");
  CREATE UNIQUE INDEX "workout_day_templates_name_idx" ON "workout_day_templates" USING btree ("name");
  CREATE INDEX "workout_day_templates_updated_at_idx" ON "workout_day_templates" USING btree ("updated_at");
  CREATE INDEX "workout_day_templates_created_at_idx" ON "workout_day_templates" USING btree ("created_at");
  CREATE INDEX "week_programs_days_order_idx" ON "week_programs_days" USING btree ("_order");
  CREATE INDEX "week_programs_days_parent_id_idx" ON "week_programs_days" USING btree ("_parent_id");
  CREATE INDEX "week_programs_days_day_idx" ON "week_programs_days" USING btree ("day_id");
  CREATE UNIQUE INDEX "week_programs_name_idx" ON "week_programs" USING btree ("name");
  CREATE INDEX "week_programs_updated_at_idx" ON "week_programs" USING btree ("updated_at");
  CREATE INDEX "week_programs_created_at_idx" ON "week_programs" USING btree ("created_at");
  CREATE INDEX "session_logs_entries_sets_order_idx" ON "session_logs_entries_sets" USING btree ("_order");
  CREATE INDEX "session_logs_entries_sets_parent_id_idx" ON "session_logs_entries_sets" USING btree ("_parent_id");
  CREATE INDEX "session_logs_entries_order_idx" ON "session_logs_entries" USING btree ("_order");
  CREATE INDEX "session_logs_entries_parent_id_idx" ON "session_logs_entries" USING btree ("_parent_id");
  CREATE INDEX "session_logs_entries_exercise_idx" ON "session_logs_entries" USING btree ("exercise_id");
  CREATE INDEX "session_logs_member_idx" ON "session_logs" USING btree ("member_id");
  CREATE INDEX "session_logs_date_idx" ON "session_logs" USING btree ("date");
  CREATE INDEX "session_logs_program_idx" ON "session_logs" USING btree ("program_id");
  CREATE INDEX "session_logs_program_day_idx" ON "session_logs" USING btree ("program_day_id");
  CREATE INDEX "session_logs_updated_at_idx" ON "session_logs" USING btree ("updated_at");
  CREATE INDEX "session_logs_created_at_idx" ON "session_logs" USING btree ("created_at");
  CREATE UNIQUE INDEX "payload_kv_key_idx" ON "payload_kv" USING btree ("key");
  CREATE INDEX "payload_locked_documents_global_slug_idx" ON "payload_locked_documents" USING btree ("global_slug");
  CREATE INDEX "payload_locked_documents_updated_at_idx" ON "payload_locked_documents" USING btree ("updated_at");
  CREATE INDEX "payload_locked_documents_created_at_idx" ON "payload_locked_documents" USING btree ("created_at");
  CREATE INDEX "payload_locked_documents_rels_order_idx" ON "payload_locked_documents_rels" USING btree ("order");
  CREATE INDEX "payload_locked_documents_rels_parent_idx" ON "payload_locked_documents_rels" USING btree ("parent_id");
  CREATE INDEX "payload_locked_documents_rels_path_idx" ON "payload_locked_documents_rels" USING btree ("path");
  CREATE INDEX "payload_locked_documents_rels_users_id_idx" ON "payload_locked_documents_rels" USING btree ("users_id");
  CREATE INDEX "payload_locked_documents_rels_foods_id_idx" ON "payload_locked_documents_rels" USING btree ("foods_id");
  CREATE INDEX "payload_locked_documents_rels_dinners_id_idx" ON "payload_locked_documents_rels" USING btree ("dinners_id");
  CREATE INDEX "payload_locked_documents_rels_meal_day_templates_id_idx" ON "payload_locked_documents_rels" USING btree ("meal_day_templates_id");
  CREATE INDEX "payload_locked_documents_rels_household_days_id_idx" ON "payload_locked_documents_rels" USING btree ("household_days_id");
  CREATE INDEX "payload_locked_documents_rels_check_offs_id_idx" ON "payload_locked_documents_rels" USING btree ("check_offs_id");
  CREATE INDEX "payload_locked_documents_rels_exercise_categories_id_idx" ON "payload_locked_documents_rels" USING btree ("exercise_categories_id");
  CREATE INDEX "payload_locked_documents_rels_exercises_id_idx" ON "payload_locked_documents_rels" USING btree ("exercises_id");
  CREATE INDEX "payload_locked_documents_rels_workout_day_templates_id_idx" ON "payload_locked_documents_rels" USING btree ("workout_day_templates_id");
  CREATE INDEX "payload_locked_documents_rels_week_programs_id_idx" ON "payload_locked_documents_rels" USING btree ("week_programs_id");
  CREATE INDEX "payload_locked_documents_rels_session_logs_id_idx" ON "payload_locked_documents_rels" USING btree ("session_logs_id");
  CREATE INDEX "payload_preferences_key_idx" ON "payload_preferences" USING btree ("key");
  CREATE INDEX "payload_preferences_updated_at_idx" ON "payload_preferences" USING btree ("updated_at");
  CREATE INDEX "payload_preferences_created_at_idx" ON "payload_preferences" USING btree ("created_at");
  CREATE INDEX "payload_preferences_rels_order_idx" ON "payload_preferences_rels" USING btree ("order");
  CREATE INDEX "payload_preferences_rels_parent_idx" ON "payload_preferences_rels" USING btree ("parent_id");
  CREATE INDEX "payload_preferences_rels_path_idx" ON "payload_preferences_rels" USING btree ("path");
  CREATE INDEX "payload_preferences_rels_users_id_idx" ON "payload_preferences_rels" USING btree ("users_id");
  CREATE INDEX "payload_migrations_updated_at_idx" ON "payload_migrations" USING btree ("updated_at");
  CREATE INDEX "payload_migrations_created_at_idx" ON "payload_migrations" USING btree ("created_at");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "users_sessions" CASCADE;
  DROP TABLE "users_passkeys" CASCADE;
  DROP TABLE "users" CASCADE;
  DROP TABLE "foods_components" CASCADE;
  DROP TABLE "foods" CASCADE;
  DROP TABLE "dinners" CASCADE;
  DROP TABLE "meal_day_templates_rows" CASCADE;
  DROP TABLE "meal_day_templates" CASCADE;
  DROP TABLE "household_days_generations" CASCADE;
  DROP TABLE "household_days" CASCADE;
  DROP TABLE "check_offs_combo_override" CASCADE;
  DROP TABLE "check_offs" CASCADE;
  DROP TABLE "exercise_categories" CASCADE;
  DROP TABLE "exercises" CASCADE;
  DROP TABLE "workout_day_templates_exercises" CASCADE;
  DROP TABLE "workout_day_templates" CASCADE;
  DROP TABLE "week_programs_days" CASCADE;
  DROP TABLE "week_programs" CASCADE;
  DROP TABLE "session_logs_entries_sets" CASCADE;
  DROP TABLE "session_logs_entries" CASCADE;
  DROP TABLE "session_logs" CASCADE;
  DROP TABLE "payload_kv" CASCADE;
  DROP TABLE "payload_locked_documents" CASCADE;
  DROP TABLE "payload_locked_documents_rels" CASCADE;
  DROP TABLE "payload_preferences" CASCADE;
  DROP TABLE "payload_preferences_rels" CASCADE;
  DROP TABLE "payload_migrations" CASCADE;
  DROP TABLE "household_settings" CASCADE;
  DROP TYPE "public"."enum_meal_day_templates_rows_meal_slot";
  DROP TYPE "public"."enum_household_days_generations_gate_answer";
  DROP TYPE "public"."enum_household_days_gate_answer";
  DROP TYPE "public"."enum_check_offs_meal_slot";
  DROP TYPE "public"."enum_exercises_kind";
  DROP TYPE "public"."enum_household_settings_timezone";`)
}
