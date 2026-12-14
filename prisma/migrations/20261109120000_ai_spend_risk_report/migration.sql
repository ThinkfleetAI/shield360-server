-- CreateTable
CREATE TABLE "ai_spend_risk_report_schedules" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "recipients" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "last_period" TEXT,
    "last_sent_at" TIMESTAMP(3),
    "attempt_period" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "locked_until" TIMESTAMP(3),
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_spend_risk_report_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_spend_risk_report_schedules_database_config_id_key" ON "ai_spend_risk_report_schedules"("database_config_id");

-- CreateIndex
CREATE INDEX "ai_spend_risk_report_schedules_organisation_id_idx" ON "ai_spend_risk_report_schedules"("organisation_id");

-- CreateIndex
CREATE INDEX "ai_spend_risk_report_schedules_enabled_idx" ON "ai_spend_risk_report_schedules"("enabled");

-- AddForeignKey
ALTER TABLE "ai_spend_risk_report_schedules" ADD CONSTRAINT "ai_spend_risk_report_schedules_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_spend_risk_report_schedules" ADD CONSTRAINT "ai_spend_risk_report_schedules_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: the AI spend & risk report — who may generate and download it:
-- every role that reads costs and reports (owners hold "*").
UPDATE "roles"
SET "permissions" = array_append("permissions", 'reports.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('reports.read' = ANY("permissions"));

-- SHIELD: who may choose its monthly email and recipients: administrators.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'reports.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" = 'admin'
  AND NOT ('reports.manage' = ANY("permissions"));
