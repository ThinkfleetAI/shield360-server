-- SHIELD: log-based metrics — definitions; the points live in each tenant's ClickHouse.
CREATE TABLE IF NOT EXISTS "log_metrics" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "aggregation" TEXT NOT NULL,
    "attribute" TEXT,
    "conditions" JSONB NOT NULL,
    "group_by" JSONB NOT NULL,
    "interval_sec" INTEGER NOT NULL DEFAULT 60,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "computed_until" TIMESTAMP(3),
    "last_run_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "log_metrics_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "log_metrics_database_config_id_key_key" ON "log_metrics"("database_config_id", "key");
CREATE INDEX IF NOT EXISTS "log_metrics_enabled_computed_until_idx" ON "log_metrics"("enabled", "computed_until");

DO $$ BEGIN
    ALTER TABLE "log_metrics" ADD CONSTRAINT "log_metrics_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
