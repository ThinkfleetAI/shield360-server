-- SHIELD: Shield360 Edge enrollment (deploy/edge/README.md): enrollment tokens
-- an admin makes, the instances that enrolled with their last heartbeat, and
-- the per-key budget instances read with the AI policy.
CREATE TABLE IF NOT EXISTS "edge_enrollment_token" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "last_used_at" TIMESTAMP(3),
    "enroll_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "edge_enrollment_token_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "edge_enrollment_token_token_hash_key" ON "edge_enrollment_token"("token_hash");
CREATE INDEX IF NOT EXISTS "edge_enrollment_token_database_config_id_idx" ON "edge_enrollment_token"("database_config_id");

CREATE TABLE IF NOT EXISTS "edge_instance" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "enrollment_token_id" TEXT,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT '',
    "routes" JSONB NOT NULL DEFAULT '[]',
    "health" TEXT NOT NULL DEFAULT 'unknown',
    "policy_version" TEXT NOT NULL DEFAULT '',
    "counters" JSONB NOT NULL DEFAULT '{}',
    "enrolled_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_heartbeat_at" TIMESTAMP(3),

    CONSTRAINT "edge_instance_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "edge_instance_device_id_key" ON "edge_instance"("device_id");
CREATE INDEX IF NOT EXISTS "edge_instance_database_config_id_idx" ON "edge_instance"("database_config_id");

CREATE TABLE IF NOT EXISTS "edge_settings" (
    "database_config_id" TEXT NOT NULL,
    "budget_limit_usd" DOUBLE PRECISION,
    "budget_period" TEXT NOT NULL DEFAULT 'day',
    "budget_key" TEXT NOT NULL DEFAULT 'header:authorization',
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "edge_settings_pkey" PRIMARY KEY ("database_config_id")
);
