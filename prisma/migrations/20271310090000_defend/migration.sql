-- SHIELD: Defend — the app-protection API: apps that run it, the events they
-- report, and the environment's Defend settings. Safe to run twice.
CREATE TABLE IF NOT EXISTS "defend_apps" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "sdk" TEXT NOT NULL DEFAULT '',
    "sdk_version" TEXT NOT NULL DEFAULT '',
    "last_policy_at" TIMESTAMP(3) NOT NULL,
    "last_report_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "defend_apps_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "defend_apps_database_config_id_app_key" ON "defend_apps"("database_config_id", "app");

CREATE TABLE IF NOT EXISTS "defend_events" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "decision" TEXT NOT NULL DEFAULT '',
    "monitored" BOOLEAN NOT NULL DEFAULT false,
    "client_type" TEXT NOT NULL DEFAULT '',
    "client_ip" TEXT NOT NULL DEFAULT '',
    "path" TEXT NOT NULL DEFAULT '',
    "method" TEXT NOT NULL DEFAULT '',
    "reasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "rule_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "count" INTEGER NOT NULL DEFAULT 1,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "defend_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "defend_events_database_config_id_occurred_at_idx" ON "defend_events"("database_config_id", "occurred_at");
CREATE INDEX IF NOT EXISTS "defend_events_database_config_id_kind_occurred_at_idx" ON "defend_events"("database_config_id", "kind", "occurred_at");

CREATE TABLE IF NOT EXISTS "defend_settings" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "trap_action" TEXT NOT NULL DEFAULT 'block',
    "trap_ttl_minutes" INTEGER NOT NULL DEFAULT 60,
    "kill_switch" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "defend_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "defend_settings_database_config_id_key" ON "defend_settings"("database_config_id");
