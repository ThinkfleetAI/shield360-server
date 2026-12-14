-- SHIELD: the AI analyst. Per-organisation settings (on or off, the alert
-- severity it investigates on its own, daily token and cost budgets, an hourly
-- run cap, pseudonymisation), an audit trail of every run (model, tokens,
-- cost, outcome; never prompt text), the queue of alert investigations, and
-- findings per database config with their status and feedback. An alert
-- records the finding its investigation produced.

-- AlterTable
ALTER TABLE "alert_events" ADD COLUMN     "analyst_finding_id" TEXT;

-- CreateTable
CREATE TABLE "analyst_settings" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "severity_floor" TEXT NOT NULL DEFAULT 'warning',
    "daily_token_budget" INTEGER NOT NULL DEFAULT 1000000,
    "daily_cost_budget_usd" DOUBLE PRECISION NOT NULL DEFAULT 10,
    "hourly_run_cap" INTEGER NOT NULL DEFAULT 20,
    "pseudonymise" BOOLEAN NOT NULL DEFAULT true,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analyst_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analyst_runs" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT,
    "feature" TEXT NOT NULL,
    "subject_type" TEXT NOT NULL,
    "subject_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "input_summary" JSONB NOT NULL DEFAULT '{}',
    "prompt_tokens" INTEGER NOT NULL DEFAULT 0,
    "completion_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "steps" INTEGER NOT NULL DEFAULT 0,
    "outcome" TEXT NOT NULL,
    "error_code" TEXT,
    "finding_id" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "analyst_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analyst_investigations" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "alert_event_id" TEXT NOT NULL,
    "alert_dedupe_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "trigger" TEXT NOT NULL DEFAULT 'auto',
    "requested_by_user_id" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMP(3),
    "finding_id" TEXT,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "analyst_investigations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "analyst_findings" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "severity" TEXT NOT NULL,
    "confidence" TEXT NOT NULL DEFAULT 'low',
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "subjects" JSONB NOT NULL DEFAULT '[]',
    "source_type" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "alert_event_id" TEXT,
    "rule_id" TEXT,
    "dedupe_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'new',
    "status_changed_at" TIMESTAMP(3),
    "status_by_user_id" TEXT,
    "feedback" TEXT,
    "feedback_by_user_id" TEXT,
    "feedback_by_email" TEXT,
    "feedback_at" TIMESTAMP(3),
    "feedback_note" TEXT NOT NULL DEFAULT '',
    "run_id" TEXT,
    "provider" TEXT,
    "model" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analyst_findings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "analyst_settings_organisation_id_key" ON "analyst_settings"("organisation_id");

-- CreateIndex
CREATE INDEX "analyst_runs_organisation_id_started_at_idx" ON "analyst_runs"("organisation_id", "started_at");

-- CreateIndex
CREATE UNIQUE INDEX "analyst_investigations_alert_event_id_key" ON "analyst_investigations"("alert_event_id");

-- CreateIndex
CREATE INDEX "analyst_investigations_status_queued_at_idx" ON "analyst_investigations"("status", "queued_at");

-- CreateIndex
CREATE INDEX "analyst_investigations_organisation_id_alert_dedupe_key_que_idx" ON "analyst_investigations"("organisation_id", "alert_dedupe_key", "queued_at");

-- CreateIndex
CREATE INDEX "analyst_investigations_organisation_id_queued_at_idx" ON "analyst_investigations"("organisation_id", "queued_at");

-- CreateIndex
CREATE INDEX "analyst_findings_database_config_id_status_created_at_idx" ON "analyst_findings"("database_config_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "analyst_findings_organisation_id_created_at_idx" ON "analyst_findings"("organisation_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "analyst_findings_organisation_id_dedupe_key_key" ON "analyst_findings"("organisation_id", "dedupe_key");

-- AddForeignKey
ALTER TABLE "analyst_settings" ADD CONSTRAINT "analyst_settings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analyst_runs" ADD CONSTRAINT "analyst_runs_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analyst_investigations" ADD CONSTRAINT "analyst_investigations_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analyst_investigations" ADD CONSTRAINT "analyst_investigations_alert_event_id_fkey" FOREIGN KEY ("alert_event_id") REFERENCES "alert_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analyst_findings" ADD CONSTRAINT "analyst_findings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "analyst_findings" ADD CONSTRAINT "analyst_findings_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- The roles Shield360 ships gain the new permissions: everyone who may read
-- alerts may read the analyst's findings; administrators, compliance officers
-- and analysts triage them and ask for investigations; only administrators
-- change the organisation's analyst settings (owners hold "*").
UPDATE "roles"
SET "permissions" = array_append("permissions", 'analyst.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('analyst.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'analyst.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst')
  AND NOT ('analyst.manage' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'analyst.settings'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin')
  AND NOT ('analyst.settings' = ANY("permissions"));
