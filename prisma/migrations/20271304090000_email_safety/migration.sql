-- SHIELD: email safety — the Outlook add-in's email checks: settings per
-- organization, judged and reported emails (no body, hashed people), and the
-- senders each environment has seen. Safe to run twice.
CREATE TABLE IF NOT EXISTS "email_safety_settings" (
    "organisation_id" TEXT NOT NULL,
    "ai_assist" BOOLEAN NOT NULL DEFAULT true,
    "link_expansion" BOOLEAN NOT NULL DEFAULT false,
    "domain_age_lookups" BOOLEAN NOT NULL DEFAULT true,
    "store_details" BOOLEAN NOT NULL DEFAULT false,
    "protected_domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "approved_oauth_app_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "email_safety_settings_pkey" PRIMARY KEY ("organisation_id")
);

CREATE TABLE IF NOT EXISTS "email_threats" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "score" INTEGER NOT NULL DEFAULT 0,
    "headline" TEXT NOT NULL DEFAULT '',
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "indicators" JSONB NOT NULL DEFAULT '{}',
    "tactic" TEXT,
    "ai_confidence" DOUBLE PRECISION,
    "sender_hash" TEXT,
    "sender_domain_hash" TEXT,
    "recipient_hash" TEXT,
    "message_key" TEXT,
    "campaign_key" TEXT,
    "reporter_user_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "case_id" TEXT,
    "sealed_details" TEXT,
    "status_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "email_threats_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "email_senders_seen" (
    "database_config_id" TEXT NOT NULL,
    "sender_hash" TEXT NOT NULL,
    "messages" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_senders_seen_pkey" PRIMARY KEY ("database_config_id","sender_hash")
);

CREATE INDEX IF NOT EXISTS "email_threats_database_config_id_created_at_idx" ON "email_threats"("database_config_id", "created_at");
CREATE INDEX IF NOT EXISTS "email_threats_database_config_id_campaign_key_idx" ON "email_threats"("database_config_id", "campaign_key");
CREATE INDEX IF NOT EXISTS "email_threats_database_config_id_message_key_idx" ON "email_threats"("database_config_id", "message_key");
CREATE INDEX IF NOT EXISTS "email_threats_reporter_user_id_created_at_idx" ON "email_threats"("reporter_user_id", "created_at");

DO $$ BEGIN
  ALTER TABLE "email_safety_settings" ADD CONSTRAINT "email_safety_settings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "email_threats" ADD CONSTRAINT "email_threats_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "email_senders_seen" ADD CONSTRAINT "email_senders_seen_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
