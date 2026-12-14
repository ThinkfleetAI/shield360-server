-- SHIELD: AI Defense — log patterns in real time: mined log templates (values
-- masked, never raw lines) with their label, and the miner's per-environment
-- state. Safe to run twice.
CREATE TABLE IF NOT EXISTS "analyst_log_templates" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "levels" JSONB NOT NULL DEFAULT '[]',
    "services" JSONB NOT NULL DEFAULT '[]',
    "first_seen_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3) NOT NULL,
    "total_count" INTEGER NOT NULL DEFAULT 0,
    "window_count" INTEGER NOT NULL DEFAULT 0,
    "rate_per_minute" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "baseline" BOOLEAN NOT NULL DEFAULT false,
    "burst_at" TIMESTAMP(3),
    "label_status" TEXT NOT NULL DEFAULT 'pending',
    "label" JSONB,
    "label_attempts" INTEGER NOT NULL DEFAULT 0,
    "label_run_id" TEXT,
    "labeled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analyst_log_templates_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "analyst_log_templates_database_config_id_hash_key" ON "analyst_log_templates"("database_config_id", "hash");
CREATE INDEX IF NOT EXISTS "analyst_log_templates_database_config_id_last_seen_at_idx" ON "analyst_log_templates"("database_config_id", "last_seen_at");
CREATE INDEX IF NOT EXISTS "analyst_log_templates_database_config_id_label_status_idx" ON "analyst_log_templates"("database_config_id", "label_status");
CREATE INDEX IF NOT EXISTS "analyst_log_templates_organisation_id_hash_idx" ON "analyst_log_templates"("organisation_id", "hash");

CREATE TABLE IF NOT EXISTS "analyst_log_pattern_scans" (
    "database_config_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "read_to" TIMESTAMP(3),
    "warmed_at" TIMESTAMP(3),
    "locked_until" TIMESTAMP(3),
    "last_outcome" TEXT,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analyst_log_pattern_scans_pkey" PRIMARY KEY ("database_config_id")
);

CREATE INDEX IF NOT EXISTS "analyst_log_pattern_scans_read_to_idx" ON "analyst_log_pattern_scans"("read_to");

DO $$ BEGIN
    ALTER TABLE "analyst_log_templates" ADD CONSTRAINT "analyst_log_templates_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "analyst_log_pattern_scans" ADD CONSTRAINT "analyst_log_pattern_scans_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
