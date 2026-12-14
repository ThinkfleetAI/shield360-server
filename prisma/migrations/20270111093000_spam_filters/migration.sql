-- SHIELD: spam filters — per-environment rules that drop noisy telemetry at ingest, and their hourly counts.
CREATE TABLE IF NOT EXISTS "spam_filter_rules" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "conditions" JSONB NOT NULL,
    "action" TEXT NOT NULL,
    "keep_percent" INTEGER,
    "keep_errors" BOOLEAN NOT NULL DEFAULT true,
    "mode" TEXT NOT NULL DEFAULT 'monitor',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_by_user_id" TEXT NOT NULL,
    "updated_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spam_filter_rules_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "spam_filter_rules_database_config_id_position_idx" ON "spam_filter_rules"("database_config_id", "position");

DO $$ BEGIN
    ALTER TABLE "spam_filter_rules" ADD CONSTRAINT "spam_filter_rules_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "spam_filter_rule_hours" (
    "id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "matched" BIGINT NOT NULL DEFAULT 0,
    "dropped" BIGINT NOT NULL DEFAULT 0,
    "would_drop" BIGINT NOT NULL DEFAULT 0,
    "sampled_kept" BIGINT NOT NULL DEFAULT 0,
    "guarded" BIGINT NOT NULL DEFAULT 0,
    "bytes" BIGINT NOT NULL DEFAULT 0,
    "dropped_errors" BIGINT NOT NULL DEFAULT 0,
    "dropped_duration_ms" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "spam_filter_rule_hours_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "spam_filter_rule_hours_rule_id_hour_key" ON "spam_filter_rule_hours"("rule_id", "hour");
CREATE INDEX IF NOT EXISTS "spam_filter_rule_hours_database_config_id_hour_idx" ON "spam_filter_rule_hours"("database_config_id", "hour");

DO $$ BEGIN
    ALTER TABLE "spam_filter_rule_hours" ADD CONSTRAINT "spam_filter_rule_hours_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "spam_filter_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
