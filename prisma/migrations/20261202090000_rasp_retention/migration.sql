-- SHIELD: runtime protection retention — the tenant's periods for the RASP tables (organisation, and an environment's shorter ones).
-- AlterTable
ALTER TABLE "data_retention_policy" ADD COLUMN     "rasp_components_days" INTEGER,
ADD COLUMN     "rasp_events_days" INTEGER,
ADD COLUMN     "rasp_snippets_days" INTEGER;

-- AlterTable
ALTER TABLE "data_retention_override" ADD COLUMN     "rasp_components_days" INTEGER,
ADD COLUMN     "rasp_events_days" INTEGER,
ADD COLUMN     "rasp_snippets_days" INTEGER;

