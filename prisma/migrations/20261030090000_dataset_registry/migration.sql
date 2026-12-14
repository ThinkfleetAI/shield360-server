-- SHIELD: dataset registry. Additive only: three new tables, the datasets that
-- train, fine-tune, evaluate or ground AI systems in an environment, their links
-- to AI inventory assets, and each dataset's steps. Foreign keys cascade from the
-- database config and the dataset. Nothing existing is altered, and no row is
-- read or written by this migration. Never the data itself: descriptions,
-- provenance, license, classifications, quality notes and references only.
--
-- SHIELD: every statement is idempotent (IF NOT EXISTS, foreign keys guarded),
-- because 20261029120000_naic_data_elements sorts first and creates ai_dataset
-- on a fresh install. Where this already ran, nothing here runs again.

-- CreateTable
CREATE TABLE IF NOT EXISTS "ai_dataset" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "owner_user_id" TEXT,
    "source_type" TEXT NOT NULL DEFAULT 'internal',
    "origin" TEXT NOT NULL DEFAULT '',
    "collection_method" TEXT NOT NULL DEFAULT '',
    "collected_from" TIMESTAMP(3),
    "collected_to" TIMESTAMP(3),
    "license" TEXT NOT NULL DEFAULT '',
    "legal_basis" TEXT,
    "legal_notes" TEXT NOT NULL DEFAULT '',
    "data_classes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sensitive_kinds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "special_categories" BOOLEAN NOT NULL DEFAULT false,
    "quality" JSONB NOT NULL DEFAULT '{}',
    "preparation" TEXT NOT NULL DEFAULT '',
    "quality_examined_at" TIMESTAMP(3),
    "retention" TEXT NOT NULL DEFAULT '',
    "version" TEXT NOT NULL DEFAULT '',
    "checksum" TEXT NOT NULL DEFAULT '',
    "location" TEXT NOT NULL DEFAULT '',
    "dictionary_tables" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lineage_sources" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "proposed_by_user_id" TEXT,
    "approved_by_user_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "retired_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_dataset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ai_dataset_system" (
    "id" TEXT NOT NULL,
    "dataset_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_dataset_system_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ai_dataset_event" (
    "id" TEXT NOT NULL,
    "dataset_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "changed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "actor_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_dataset_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ai_dataset_config_status_idx" ON "ai_dataset"("database_config_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ai_dataset_config_name_key" ON "ai_dataset"("database_config_id", "name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ai_dataset_system_config_asset_idx" ON "ai_dataset_system"("database_config_id", "asset_key");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ai_dataset_system_dataset_asset_key" ON "ai_dataset_system"("dataset_id", "asset_key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ai_dataset_event_dataset_created_idx" ON "ai_dataset_event"("dataset_id", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ai_dataset_event_config_created_idx" ON "ai_dataset_event"("database_config_id", "created_at");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_dataset_database_config_id_fkey' AND conrelid = '"ai_dataset"'::regclass) THEN
        ALTER TABLE "ai_dataset" ADD CONSTRAINT "ai_dataset_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_dataset_system_dataset_id_fkey' AND conrelid = '"ai_dataset_system"'::regclass) THEN
        ALTER TABLE "ai_dataset_system" ADD CONSTRAINT "ai_dataset_system_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "ai_dataset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_dataset_event_dataset_id_fkey' AND conrelid = '"ai_dataset_event"'::regclass) THEN
        ALTER TABLE "ai_dataset_event" ADD CONSTRAINT "ai_dataset_event_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "ai_dataset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

