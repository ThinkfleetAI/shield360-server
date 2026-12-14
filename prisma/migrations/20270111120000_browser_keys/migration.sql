-- SHIELD: browser monitoring (RUM) — public browser keys. New table only;
-- nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "browser_keys" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "origins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "query_params" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_by_user_id" TEXT,
    "revoked_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "browser_keys_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "browser_keys_public_key_key" ON "browser_keys"("public_key");
CREATE INDEX IF NOT EXISTS "browser_keys_database_config_id_idx" ON "browser_keys"("database_config_id");

DO $$ BEGIN
    ALTER TABLE "browser_keys" ADD CONSTRAINT "browser_keys_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
