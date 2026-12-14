-- The AI analyst's own checks (the plausibility auditor and the cost waste
-- finder): one row per database config recording when they last ran, and a
-- lease so two scans of one environment never overlap.

-- CreateTable
CREATE TABLE "analyst_check_scans" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "last_trigger" TEXT,
    "last_requested_by_user_id" TEXT,
    "last_started_at" TIMESTAMP(3),
    "last_finished_at" TIMESTAMP(3),
    "last_outcome" TEXT,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "locked_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analyst_check_scans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "analyst_check_scans_database_config_id_key" ON "analyst_check_scans"("database_config_id");

-- CreateIndex
CREATE INDEX "analyst_check_scans_last_started_at_idx" ON "analyst_check_scans"("last_started_at");

-- AddForeignKey
ALTER TABLE "analyst_check_scans" ADD CONSTRAINT "analyst_check_scans_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
