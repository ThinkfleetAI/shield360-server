-- SHIELD: NAIC Exhibit D data elements, data dictionary and privacy (Exhibit B
-- 3i). Additive only: four columns with defaults on ai_dataset, and two new
-- tables, each dataset's NAIC data element tags and its data dictionary
-- fields. Foreign keys cascade from the dataset. No row is read or rewritten.
-- Never the data itself: element types, uses, sources, vendors and field
-- descriptions only.

-- SHIELD: this migration sorts before 20261030090000_dataset_registry, which
-- creates ai_dataset, so on an empty database it ran first and failed. It now
-- creates ai_dataset itself, exactly as the registry defines it, when the table
-- is not there yet; where the registry already ran (every database that applied
-- this migration before) it does nothing. The registry migration is idempotent
-- in turn, so the two apply cleanly in either order.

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

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ai_dataset_config_status_idx" ON "ai_dataset"("database_config_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ai_dataset_config_name_key" ON "ai_dataset"("database_config_id", "name");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ai_dataset_database_config_id_fkey' AND conrelid = '"ai_dataset"'::regclass) THEN
        ALTER TABLE "ai_dataset" ADD CONSTRAINT "ai_dataset_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- AlterTable
ALTER TABLE "ai_dataset" ADD COLUMN "external_consumer_data" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "sensitive_attributes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "privacy_notice" TEXT NOT NULL DEFAULT '',
ADD COLUMN "npi_present" BOOLEAN;

-- CreateTable
CREATE TABLE "ai_dataset_element" (
    "id" TEXT NOT NULL,
    "dataset_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "element" TEXT NOT NULL,
    "other_label" TEXT NOT NULL DEFAULT '',
    "asset_key" TEXT NOT NULL DEFAULT '',
    "uses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "usage" TEXT NOT NULL DEFAULT '',
    "output_use" TEXT NOT NULL DEFAULT '',
    "internal_source" TEXT NOT NULL DEFAULT '',
    "vendor_name" TEXT NOT NULL DEFAULT '',
    "vendor_key" TEXT,
    "lines_of_business" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_dataset_element_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_dataset_field" (
    "id" TEXT NOT NULL,
    "dataset_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "data_type" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT '',
    "element" TEXT,
    "sensitive" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_dataset_field_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_dataset_element_dataset_element_key" ON "ai_dataset_element"("dataset_id", "element", "other_label", "asset_key");

-- CreateIndex
CREATE INDEX "ai_dataset_element_config_element_idx" ON "ai_dataset_element"("database_config_id", "element");

-- CreateIndex
CREATE UNIQUE INDEX "ai_dataset_field_dataset_name_key" ON "ai_dataset_field"("dataset_id", "name");

-- CreateIndex
CREATE INDEX "ai_dataset_field_config_idx" ON "ai_dataset_field"("database_config_id");

-- AddForeignKey
ALTER TABLE "ai_dataset_element" ADD CONSTRAINT "ai_dataset_element_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "ai_dataset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_dataset_field" ADD CONSTRAINT "ai_dataset_field_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "ai_dataset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
