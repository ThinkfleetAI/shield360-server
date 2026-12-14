-- SHIELD: ingest caps — per-environment daily caps and sampling, label drops
-- (the cardinality view's "drop this label") and the usage meter's daily
-- counts. New tables only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "ingest_caps" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "service" TEXT NOT NULL DEFAULT '',
    "daily_limit" BIGINT,
    "keep_percent" INTEGER NOT NULL DEFAULT 100,
    "overflow_keep_percent" INTEGER NOT NULL DEFAULT 0,
    "keep_errors" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" TEXT NOT NULL,
    "updated_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ingest_caps_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ingest_label_rules" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "metric" TEXT NOT NULL DEFAULT '',
    "label" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" TEXT NOT NULL,
    "updated_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ingest_label_rules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ingest_usage_days" (
    "database_config_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "signal" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "received" BIGINT NOT NULL DEFAULT 0,
    "kept" BIGINT NOT NULL DEFAULT 0,
    "capped" BIGINT NOT NULL DEFAULT 0,
    "sampled" BIGINT NOT NULL DEFAULT 0,
    "labels_dropped" BIGINT NOT NULL DEFAULT 0,
    "bytes" BIGINT NOT NULL DEFAULT 0,

    CONSTRAINT "ingest_usage_days_pkey" PRIMARY KEY ("database_config_id","day","signal","service")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ingest_caps_database_config_id_signal_service_key" ON "ingest_caps"("database_config_id", "signal", "service");

CREATE UNIQUE INDEX IF NOT EXISTS "ingest_label_rules_database_config_id_signal_metric_label_key" ON "ingest_label_rules"("database_config_id", "signal", "metric", "label");

CREATE INDEX IF NOT EXISTS "ingest_usage_days_database_config_id_day_idx" ON "ingest_usage_days"("database_config_id", "day");

DO $$ BEGIN
    ALTER TABLE "ingest_caps" ADD CONSTRAINT "ingest_caps_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "ingest_label_rules" ADD CONSTRAINT "ingest_label_rules_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "ingest_usage_days" ADD CONSTRAINT "ingest_usage_days_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

