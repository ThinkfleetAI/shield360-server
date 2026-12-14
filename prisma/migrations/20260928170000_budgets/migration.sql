-- Budgets and forecasts: an amount of AI spend for a calendar month or
-- quarter, on a project or one team, person, tool, model or API key, with the
-- thresholds that raise alerts. The organisation gains the zone its calendar
-- follows, so a month starts at its midnight rather than UTC's.

-- AlterTable
ALTER TABLE "organisations" ADD COLUMN "timezone" TEXT;

-- CreateTable
CREATE TABLE "budgets" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scope_type" TEXT NOT NULL,
    "scope_value" TEXT,
    "scope_label" TEXT,
    "period" TEXT NOT NULL,
    "amount_usd" DOUBLE PRECISION NOT NULL,
    "basis" TEXT NOT NULL DEFAULT 'charged',
    "thresholds" INTEGER[] DEFAULT ARRAY[50, 80, 100]::INTEGER[],
    "owner_user_id" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'no_data',
    "snapshot" JSONB,
    "alert_state" JSONB NOT NULL DEFAULT '{}',
    "last_evaluated_at" TIMESTAMP(3),
    "last_error" TEXT,
    "locked_until" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "budgets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "budgets_organisation_id_project_id_database_config_id_idx" ON "budgets"("organisation_id", "project_id", "database_config_id");

-- CreateIndex
CREATE INDEX "budgets_enabled_last_evaluated_at_idx" ON "budgets"("enabled", "last_evaluated_at");

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The roles Shield360 ships gain the new permissions. System roles are stored
-- once and do not follow the catalog on their own, so the grant is written
-- here: everyone who reads costs may read budgets; administrators manage them
-- (owners hold "*" already).
UPDATE "roles"
SET "permissions" = array_append("permissions", 'budgets.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('budgets.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'budgets.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" = 'admin'
  AND NOT ('budgets.manage' = ANY("permissions"));
