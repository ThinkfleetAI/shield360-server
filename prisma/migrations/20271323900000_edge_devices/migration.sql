-- SHIELD: trusted device keys (cli/internal/edge/devices.go). The P-256
-- public keys of devices an app registered, per environment, which Edge
-- reads through /api/edge/devices. Only public keys; the user is a
-- pseudonymous id from the app, never an email. New table; nothing existing
-- changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "edge_device" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "user_ref" TEXT NOT NULL DEFAULT '',
    "label" TEXT NOT NULL DEFAULT '',
    "public_key" TEXT NOT NULL,
    "app" TEXT NOT NULL DEFAULT '',
    "routes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "paths" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "trust" TEXT NOT NULL DEFAULT 'software',
    "requests_per_minute" INTEGER,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "last_seen_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "edge_device_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "edge_device_database_config_id_idx" ON "edge_device"("database_config_id");
CREATE UNIQUE INDEX IF NOT EXISTS "edge_device_database_config_id_public_key_key" ON "edge_device"("database_config_id", "public_key");
