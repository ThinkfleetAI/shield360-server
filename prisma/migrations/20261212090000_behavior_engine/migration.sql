-- SHIELD: behavior engine: each organisation's switch and thresholds, and the
-- findings per environment.
CREATE TABLE IF NOT EXISTS "behavior_settings" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "alert_min_severity" TEXT NOT NULL DEFAULT 'critical',
    "cooldown_minutes" INTEGER NOT NULL DEFAULT 60,
    "sensitivity" TEXT NOT NULL DEFAULT 'normal',
    "prediction_horizon_minutes" INTEGER NOT NULL DEFAULT 60,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "behavior_settings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "behavior_settings_organisation_id_key" ON "behavior_settings"("organisation_id");

DO $$ BEGIN
    ALTER TABLE "behavior_settings" ADD CONSTRAINT "behavior_settings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "behavior_findings" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "dimension" TEXT NOT NULL DEFAULT '',
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "value" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3) NOT NULL,
    "alerted_at" TIMESTAMP(3),
    "alerted_severity" TEXT,
    "status_changed_at" TIMESTAMP(3),
    "status_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "behavior_findings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "behavior_findings_database_config_id_dedupe_key_key" ON "behavior_findings"("database_config_id", "dedupe_key");
CREATE INDEX IF NOT EXISTS "behavior_findings_database_config_id_status_last_seen_at_idx" ON "behavior_findings"("database_config_id", "status", "last_seen_at");
CREATE INDEX IF NOT EXISTS "behavior_findings_organisation_id_status_last_seen_at_idx" ON "behavior_findings"("organisation_id", "status", "last_seen_at");

DO $$ BEGIN
    ALTER TABLE "behavior_findings" ADD CONSTRAINT "behavior_findings_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
