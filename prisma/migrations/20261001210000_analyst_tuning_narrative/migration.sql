-- The AI analyst's policy tuning, unknown-AI classification and weekly
-- briefing: the briefing's week and lease on each environment's scan row, and
-- the environment's own additions to the AI catalogue (approved, rejected, or
-- screened as not AI by the analyst).

-- AlterTable
ALTER TABLE "analyst_check_scans" ADD COLUMN "narrative_week" TEXT,
ADD COLUMN "narrative_started_at" TIMESTAMP(3),
ADD COLUMN "narrative_locked_until" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "analyst_catalog_entries" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "vendor" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT 'other',
    "finding_id" TEXT,
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analyst_catalog_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "analyst_catalog_entries_database_config_id_kind_name_key" ON "analyst_catalog_entries"("database_config_id", "kind", "name");

-- CreateIndex
CREATE INDEX "analyst_catalog_entries_database_config_id_status_idx" ON "analyst_catalog_entries"("database_config_id", "status");

-- AddForeignKey
ALTER TABLE "analyst_catalog_entries" ADD CONSTRAINT "analyst_catalog_entries_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
