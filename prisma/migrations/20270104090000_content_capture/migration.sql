-- SHIELD: content capture — "Request and response contents" in Data
-- retention, and the encrypted credential store. New columns default to
-- nothing captured and nothing kept; a new table. Safe to run twice.

ALTER TABLE "data_retention_policy" ADD COLUMN IF NOT EXISTS "capture_mode" TEXT NOT NULL DEFAULT 'off';
ALTER TABLE "data_retention_policy" ADD COLUMN IF NOT EXISTS "capture_sample_percent" INTEGER;
ALTER TABLE "data_retention_policy" ADD COLUMN IF NOT EXISTS "capture_body_bytes" INTEGER;
ALTER TABLE "data_retention_policy" ADD COLUMN IF NOT EXISTS "store_credentials" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "data_retention_policy" ADD COLUMN IF NOT EXISTS "credential_retention_days" INTEGER;

ALTER TABLE "data_retention_override" ADD COLUMN IF NOT EXISTS "capture_mode" TEXT;
ALTER TABLE "data_retention_override" ADD COLUMN IF NOT EXISTS "capture_sample_percent" INTEGER;
ALTER TABLE "data_retention_override" ADD COLUMN IF NOT EXISTS "capture_body_bytes" INTEGER;
ALTER TABLE "data_retention_override" ADD COLUMN IF NOT EXISTS "store_credentials" BOOLEAN;
ALTER TABLE "data_retention_override" ADD COLUMN IF NOT EXISTS "credential_retention_days" INTEGER;

CREATE TABLE IF NOT EXISTS "captured_credentials" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT '',
    "seen_count" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "captured_credentials_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "captured_credentials_database_config_id_kind_fingerprint_key" ON "captured_credentials"("database_config_id", "kind", "fingerprint");
CREATE INDEX IF NOT EXISTS "captured_credentials_database_config_id_last_seen_at_idx" ON "captured_credentials"("database_config_id", "last_seen_at");
