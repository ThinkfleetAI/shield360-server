-- SHIELD: dynamic honeypots — what each Edge instance reports (null while
-- off), and the environment's switch, mode and crumb secret (encrypted).
-- Safe to run twice.
ALTER TABLE "edge_instance" ADD COLUMN IF NOT EXISTS "honeypots" JSONB;

CREATE TABLE IF NOT EXISTS "edge_honeypot_settings" (
    "database_config_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "mode" TEXT NOT NULL DEFAULT 'monitor',
    "secret" TEXT NOT NULL DEFAULT '',
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "edge_honeypot_settings_pkey" PRIMARY KEY ("database_config_id")
);
