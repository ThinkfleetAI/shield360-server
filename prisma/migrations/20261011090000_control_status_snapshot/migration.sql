-- SHIELD: control status history. Per database config (environment), framework
-- control and UTC day: the control's status, its checks counted by status and
-- short reason codes (check ids). No raw events, user identifiers or Statement
-- of Applicability free text. Written by the daily job, which replaces a day
-- it runs again and deletes rows past the retention. Presence checks are
-- measured over a trailing window ending with the day, breach checks over the
-- day alone; both window lengths are recorded with each row.

-- CreateTable
CREATE TABLE "control_status_snapshot" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "framework" TEXT NOT NULL,
    "control_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "checks_met" INTEGER NOT NULL DEFAULT 0,
    "checks_gap" INTEGER NOT NULL DEFAULT 0,
    "checks_no_evidence" INTEGER NOT NULL DEFAULT 0,
    "checks_not_applicable" INTEGER NOT NULL DEFAULT 0,
    "reasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "presence_window_days" INTEGER NOT NULL DEFAULT 7,
    "breach_window_days" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "control_status_snapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "control_status_snapshot_config_framework_control_day_key" ON "control_status_snapshot"("database_config_id", "framework", "control_id", "day");

-- CreateIndex
CREATE INDEX "control_status_snapshot_config_day_idx" ON "control_status_snapshot"("database_config_id", "day");

-- CreateIndex
CREATE INDEX "control_status_snapshot_day_idx" ON "control_status_snapshot"("day");

-- AddForeignKey
ALTER TABLE "control_status_snapshot" ADD CONSTRAINT "control_status_snapshot_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
