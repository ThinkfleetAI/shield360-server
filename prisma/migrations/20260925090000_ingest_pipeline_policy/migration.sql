-- SHIELD: per-database-config settings for the ingest pipeline (attribute
-- mapping, secret redaction, ingest-time pricing). Absent rows mean the
-- defaults: every step on, built-in rules only.

-- CreateTable
CREATE TABLE "ingest_pipeline_policy" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "map_vendor_attributes" BOOLEAN NOT NULL DEFAULT true,
    "redact_secrets" BOOLEAN NOT NULL DEFAULT true,
    "price_at_ingest" BOOLEAN NOT NULL DEFAULT true,
    "overwrite_sdk_cost" BOOLEAN NOT NULL DEFAULT false,
    "extra_redaction_patterns" TEXT NOT NULL DEFAULT '[]',
    "updated_by_user_id" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ingest_pipeline_policy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ingest_pipeline_policy_database_config_id_key" ON "ingest_pipeline_policy"("database_config_id");

-- AddForeignKey
ALTER TABLE "ingest_pipeline_policy" ADD CONSTRAINT "ingest_pipeline_policy_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
