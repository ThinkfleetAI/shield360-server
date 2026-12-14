-- SHIELD: collector protection: an environment's collector rules (sdk/rasp/README.md
-- "Collector contexts") and decoy credential (canary) settings.
-- CreateTable
CREATE TABLE IF NOT EXISTS "collector_protection" (
    "database_config_id" TEXT NOT NULL,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "canary_enabled" BOOLEAN NOT NULL DEFAULT false,
    "canary_locations" JSONB NOT NULL DEFAULT '{}',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "collector_protection_pkey" PRIMARY KEY ("database_config_id")
);
