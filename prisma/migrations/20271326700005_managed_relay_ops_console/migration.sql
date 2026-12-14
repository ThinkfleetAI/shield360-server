-- SHIELD: managed relay (customer side) and operator console (provider side).

CREATE TABLE IF NOT EXISTS "managed_relays" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL DEFAULT 'shield360',
    "console_url" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "console_key" TEXT NOT NULL,
    "enrol_code" TEXT,
    "public_key" TEXT NOT NULL,
    "private_key" TEXT NOT NULL,
    "key_pinned_at" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "opt_ins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "seq" INTEGER NOT NULL DEFAULT 0,
    "pending_acks" JSONB NOT NULL DEFAULT '[]',
    "full_sent_at" TIMESTAMP(3),
    "last_sent_at" TIMESTAMP(3),
    "last_attempt_at" TIMESTAMP(3),
    "last_error" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "locked_until" TIMESTAMP(3),
    "enabled_by_user_id" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "managed_relays_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "managed_relays_organisation_id_key" ON "managed_relays"("organisation_id");
CREATE INDEX IF NOT EXISTS "managed_relays_enabled_next_attempt_at_idx" ON "managed_relays"("enabled", "next_attempt_at");
DO $$ BEGIN
    ALTER TABLE "managed_relays" ADD CONSTRAINT "managed_relays_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "managed_relay_inbound" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "result_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "managed_relay_inbound_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "managed_relay_inbound_organisation_id_message_id_key" ON "managed_relay_inbound"("organisation_id", "message_id");
CREATE INDEX IF NOT EXISTS "managed_relay_inbound_organisation_id_created_at_idx" ON "managed_relay_inbound"("organisation_id", "created_at");
DO $$ BEGIN
    ALTER TABLE "managed_relay_inbound" ADD CONSTRAINT "managed_relay_inbound_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "ops_console_keys" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "public_key" TEXT NOT NULL,
    "private_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ops_console_keys_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ops_customers" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "license_id" TEXT,
    "deployment_id" TEXT,
    "enrol_code_hash" TEXT,
    "enrol_expires_at" TIMESTAMP(3),
    "public_key" TEXT,
    "key_pinned_at" TIMESTAMP(3),
    "last_seq" INTEGER NOT NULL DEFAULT 0,
    "last_batch_at" TIMESTAMP(3),
    "snapshot" JSONB NOT NULL DEFAULT '{}',
    "tier" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ops_customers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "ops_batches" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ops_batches_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ops_batches_customer_id_batch_id_key" ON "ops_batches"("customer_id", "batch_id");
CREATE INDEX IF NOT EXISTS "ops_batches_received_at_idx" ON "ops_batches"("received_at");
DO $$ BEGIN
    ALTER TABLE "ops_batches" ADD CONSTRAINT "ops_batches_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "ops_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "ops_items" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "detail" TEXT,
    "title" TEXT,
    "environment_id" TEXT,
    "opened_at" TIMESTAMP(3) NOT NULL,
    "due_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "assignee_user_id" TEXT,
    "assignee_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ops_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ops_items_customer_id_kind_ref_key" ON "ops_items"("customer_id", "kind", "ref");
CREATE INDEX IF NOT EXISTS "ops_items_status_severity_due_at_idx" ON "ops_items"("status", "severity", "due_at");
DO $$ BEGIN
    ALTER TABLE "ops_items" ADD CONSTRAINT "ops_items_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "ops_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "ops_outbound" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "delivered_at" TIMESTAMP(3),
    "acked_at" TIMESTAMP(3),
    "outcome" TEXT,
    "reason" TEXT,
    "result_ref" TEXT,
    "created_by_user_id" TEXT NOT NULL,
    "created_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ops_outbound_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ops_outbound_customer_id_acked_at_expires_at_idx" ON "ops_outbound"("customer_id", "acked_at", "expires_at");
DO $$ BEGIN
    ALTER TABLE "ops_outbound" ADD CONSTRAINT "ops_outbound_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "ops_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "ops_customer_months" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ops_customer_months_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ops_customer_months_customer_id_month_key" ON "ops_customer_months"("customer_id", "month");
DO $$ BEGIN
    ALTER TABLE "ops_customer_months" ADD CONSTRAINT "ops_customer_months_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "ops_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
