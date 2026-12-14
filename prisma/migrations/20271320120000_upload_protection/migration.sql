-- SHIELD: uploads — upload protection settings (an environment's defaults in
-- the row with app '', each app's overrides in its own row) and the deep scan
-- engines' last reported status per app. Safe to run twice.
CREATE TABLE IF NOT EXISTS "upload_protection_settings" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL DEFAULT '',
    "settings" JSONB NOT NULL DEFAULT '{}',
    "reputation_provider" TEXT,
    "reputation_key_enc" TEXT,
    "test_id" TEXT,
    "test_requested_at" TIMESTAMP(3),
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "upload_protection_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "upload_protection_settings_database_config_id_app_key" ON "upload_protection_settings"("database_config_id", "app");

CREATE TABLE IF NOT EXISTS "upload_scanner_status" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "fail_mode" TEXT NOT NULL DEFAULT 'open',
    "since" TIMESTAMP(3) NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "test_id" TEXT,
    "reported_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "upload_scanner_status_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "upload_scanner_status_database_config_id_app_engine_key" ON "upload_scanner_status"("database_config_id", "app", "engine");
