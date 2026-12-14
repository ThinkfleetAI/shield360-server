-- SHIELD: external firewalls — attached cloud firewalls (Cloudflare, AWS WAF,
-- AWS security groups, Azure WAF / NSG, GCP Cloud Armor), the environments
-- each protects, and the Shield360-owned entries written there. Secrets are
-- encrypted by the application (enc:v1). Safe to run twice.

CREATE TABLE IF NOT EXISTS "external_firewalls" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "config" JSONB NOT NULL DEFAULT '{}',
    "secret_encrypted" TEXT,
    "external_id" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'unchecked',
    "last_error" TEXT,
    "last_error_detail" TEXT,
    "last_checked_at" TIMESTAMP(3),
    "last_synced_at" TIMESTAMP(3),
    "locked_until" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "external_firewalls_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "external_firewalls_organisation_id_idx" ON "external_firewalls"("organisation_id");
DO $$ BEGIN
    ALTER TABLE "external_firewalls" ADD CONSTRAINT "external_firewalls_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "external_firewall_environments" (
    "firewall_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "external_firewall_environments_pkey" PRIMARY KEY ("firewall_id", "database_config_id")
);
CREATE INDEX IF NOT EXISTS "external_firewall_environments_database_config_id_idx" ON "external_firewall_environments"("database_config_id");
DO $$ BEGIN
    ALTER TABLE "external_firewall_environments" ADD CONSTRAINT "external_firewall_environments_firewall_id_fkey" FOREIGN KEY ("firewall_id") REFERENCES "external_firewalls"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "external_firewall_entries" (
    "id" TEXT NOT NULL,
    "firewall_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "actor_kind" TEXT NOT NULL,
    "actor_value" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "paths" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sources" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expires_at" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'pending',
    "remote_ref" TEXT,
    "last_error" TEXT,
    "last_error_detail" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "external_firewall_entries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "external_firewall_entries_firewall_id_key_key" ON "external_firewall_entries"("firewall_id", "key");
CREATE INDEX IF NOT EXISTS "external_firewall_entries_status_next_attempt_at_idx" ON "external_firewall_entries"("status", "next_attempt_at");
CREATE INDEX IF NOT EXISTS "external_firewall_entries_expires_at_idx" ON "external_firewall_entries"("expires_at");
DO $$ BEGIN
    ALTER TABLE "external_firewall_entries" ADD CONSTRAINT "external_firewall_entries_firewall_id_fkey" FOREIGN KEY ("firewall_id") REFERENCES "external_firewalls"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
