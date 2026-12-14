-- SHIELD: trusted device keys — kiosk pairings (src/lib/platform/edge/device-pairing.ts).
-- A kiosk's pending request to be paired: its public key, label and an HMAC
-- of the 6-digit code it shows, for 10 minutes. New table; nothing existing
-- changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "edge_device_pairing" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "browser_key_id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "device_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "edge_device_pairing_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "edge_device_pairing_database_config_id_code_hash_key" ON "edge_device_pairing"("database_config_id", "code_hash");
CREATE INDEX IF NOT EXISTS "edge_device_pairing_database_config_id_status_idx" ON "edge_device_pairing"("database_config_id", "status");
