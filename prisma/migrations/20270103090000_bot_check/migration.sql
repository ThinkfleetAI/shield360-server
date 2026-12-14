-- SHIELD: Shield360 Bot Check. New tables only; nothing existing changes.
-- Safe to run twice.

CREATE TABLE IF NOT EXISTS "bot_check_sites" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "secret_hash" TEXT NOT NULL,
    "secret_hint" TEXT NOT NULL,
    "hostnames" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mode" TEXT NOT NULL DEFAULT 'enforce',
    "allow_sandboxed" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" TEXT,
    "secret_rotated_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bot_check_sites_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "bot_check_events" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "site_id" TEXT NOT NULL,
    "token_hash" TEXT,
    "passport_id" TEXT,
    "success" BOOLEAN NOT NULL,
    "verdict" TEXT NOT NULL,
    "error_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signals" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hostname" TEXT NOT NULL DEFAULT '',
    "agent" TEXT,
    "visitor_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bot_check_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "bot_check_sites_public_key_key" ON "bot_check_sites"("public_key");
CREATE UNIQUE INDEX IF NOT EXISTS "bot_check_sites_secret_hash_key" ON "bot_check_sites"("secret_hash");
CREATE INDEX IF NOT EXISTS "bot_check_sites_database_config_id_idx" ON "bot_check_sites"("database_config_id");
CREATE UNIQUE INDEX IF NOT EXISTS "bot_check_events_token_hash_key" ON "bot_check_events"("token_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "bot_check_events_site_id_passport_id_key" ON "bot_check_events"("site_id", "passport_id");
CREATE INDEX IF NOT EXISTS "bot_check_events_site_id_created_at_idx" ON "bot_check_events"("site_id", "created_at");
CREATE INDEX IF NOT EXISTS "bot_check_events_site_id_visitor_hash_created_at_idx" ON "bot_check_events"("site_id", "visitor_hash", "created_at");
CREATE INDEX IF NOT EXISTS "bot_check_events_database_config_id_created_at_idx" ON "bot_check_events"("database_config_id", "created_at");
CREATE INDEX IF NOT EXISTS "bot_check_events_created_at_idx" ON "bot_check_events"("created_at");

DO $$ BEGIN
    ALTER TABLE "bot_check_sites" ADD CONSTRAINT "bot_check_sites_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "bot_check_events" ADD CONSTRAINT "bot_check_events_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "bot_check_events" ADD CONSTRAINT "bot_check_events_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "bot_check_sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
