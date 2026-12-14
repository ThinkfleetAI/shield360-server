-- SHIELD: identity-aware access — identity providers for Edge sign-in, the
-- environment's Edge sign-in keys, and the edition each Edge instance reports.
-- New tables and one new column with a default; nothing existing changes.
-- Safe to run twice.

CREATE TABLE IF NOT EXISTS "edge_identity_providers" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "preset" TEXT NOT NULL DEFAULT 'generic',
    "issuer" TEXT NOT NULL,
    "client_id" TEXT NOT NULL,
    "client_secret_encrypted" TEXT,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "groups_claim" TEXT NOT NULL DEFAULT 'groups',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "discovery" JSONB NOT NULL DEFAULT '{}',
    "discovered_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "edge_identity_providers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "edge_identity_providers_database_config_id_slug_key" ON "edge_identity_providers"("database_config_id", "slug");

DO $$ BEGIN
    ALTER TABLE "edge_identity_providers" ADD CONSTRAINT "edge_identity_providers_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "edge_auth_keys" (
    "database_config_id" TEXT NOT NULL,
    "session_key_encrypted" TEXT NOT NULL,
    "pseudonym_key_encrypted" TEXT NOT NULL,
    "assertion_kid" TEXT NOT NULL,
    "assertion_key_encrypted" TEXT NOT NULL,
    "assertion_public_keys" JSONB NOT NULL DEFAULT '[]',
    "rotated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotated_by_user_id" TEXT,

    CONSTRAINT "edge_auth_keys_pkey" PRIMARY KEY ("database_config_id")
);

DO $$ BEGIN
    ALTER TABLE "edge_auth_keys" ADD CONSTRAINT "edge_auth_keys_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "edge_instance" ADD COLUMN IF NOT EXISTS "edition" TEXT NOT NULL DEFAULT '';
ALTER TABLE "edge_instance" ADD COLUMN IF NOT EXISTS "capabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
