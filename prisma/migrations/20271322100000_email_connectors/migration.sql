-- SHIELD: email connectors — org-wide Microsoft 365 and Google Workspace mail
-- connectors: the connector, the mailboxes it watches (keyed hashes), the
-- queue of announced messages (ids only), the organization's quarantine and
-- body opt-ins, and what a connector did to a kept email. Safe to run twice.
ALTER TABLE "email_safety_settings" ADD COLUMN IF NOT EXISTS "quarantine_allowed" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "email_safety_settings" ADD COLUMN IF NOT EXISTS "store_bodies" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "email_safety_settings" ADD COLUMN IF NOT EXISTS "blocked_sender_domains" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "email_threats" ADD COLUMN IF NOT EXISTS "connector_id" TEXT;
ALTER TABLE "email_threats" ADD COLUMN IF NOT EXISTS "mailbox_id" TEXT;
ALTER TABLE "email_threats" ADD COLUMN IF NOT EXISTS "provider_message_id" TEXT;
ALTER TABLE "email_threats" ADD COLUMN IF NOT EXISTS "connector_action" TEXT;
ALTER TABLE "email_threats" ADD COLUMN IF NOT EXISTS "sealed_body" TEXT;
CREATE INDEX IF NOT EXISTS "email_threats_connector_id_provider_message_id_idx" ON "email_threats"("connector_id", "provider_message_id");

CREATE TABLE IF NOT EXISTS "email_connectors" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "mode" TEXT NOT NULL DEFAULT 'monitor',
    "tenant_ref" TEXT,
    "write_access" BOOLEAN NOT NULL DEFAULT false,
    "sealed_credentials" TEXT,
    "sealed_webhook_secret" TEXT,
    "consent_state_hash" TEXT,
    "consent_expires_at" TIMESTAMP(3),
    "health" JSONB NOT NULL DEFAULT '[]',
    "mailbox_count" INTEGER NOT NULL DEFAULT 0,
    "last_sync_at" TIMESTAMP(3),
    "last_notification_at" TIMESTAMP(3),
    "last_reconcile_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "email_connectors_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "email_connectors_organisation_id_provider_key" ON "email_connectors"("organisation_id", "provider");
CREATE INDEX IF NOT EXISTS "email_connectors_status_idx" ON "email_connectors"("status");

CREATE TABLE IF NOT EXISTS "email_connector_mailboxes" (
    "id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "mailbox_key" TEXT NOT NULL,
    "provider_user_id" TEXT NOT NULL,
    "sealed_address" TEXT,
    "state" TEXT NOT NULL DEFAULT 'active',
    "subscription_id" TEXT,
    "subscription_expires_at" TIMESTAMP(3),
    "cursor" TEXT,
    "quarantine_ref" TEXT,
    "tag_ref" TEXT,
    "last_checked_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "email_connector_mailboxes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "email_connector_mailboxes_connector_id_provider_user_id_key" ON "email_connector_mailboxes"("connector_id", "provider_user_id");
CREATE INDEX IF NOT EXISTS "email_connector_mailboxes_subscription_id_idx" ON "email_connector_mailboxes"("subscription_id");
CREATE INDEX IF NOT EXISTS "email_connector_mailboxes_connector_id_last_checked_at_idx" ON "email_connector_mailboxes"("connector_id", "last_checked_at");

CREATE TABLE IF NOT EXISTS "email_connector_queue" (
    "id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "mailbox_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "not_before" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "done_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "email_connector_queue_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "email_connector_queue_mailbox_id_message_id_key" ON "email_connector_queue"("mailbox_id", "message_id");
CREATE INDEX IF NOT EXISTS "email_connector_queue_connector_id_done_at_not_before_idx" ON "email_connector_queue"("connector_id", "done_at", "not_before");

DO $$ BEGIN
    ALTER TABLE "email_connectors" ADD CONSTRAINT "email_connectors_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "email_connector_mailboxes" ADD CONSTRAINT "email_connector_mailboxes_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "email_connectors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "email_connector_queue" ADD CONSTRAINT "email_connector_queue_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "email_connectors"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
