-- SHIELD: automation workflows — a trigger, conditions and ordered steps from
-- a fixed catalog of existing actions, and one recorded run per workflow and
-- trigger event (src/lib/automation). Two new tables; nothing existing
-- changes. Safe to run twice.
-- CreateTable
CREATE TABLE IF NOT EXISTS "automation_workflows" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "dry_run" BOOLEAN NOT NULL DEFAULT true,
    "trigger" JSONB NOT NULL DEFAULT '{}',
    "conditions" JSONB NOT NULL DEFAULT '{}',
    "steps" JSONB NOT NULL DEFAULT '[]',
    "max_runs_per_hour" INTEGER NOT NULL DEFAULT 10,
    "remediations_per_hour" INTEGER NOT NULL DEFAULT 3,
    "remediation_window_at" TIMESTAMP(3),
    "remediation_count" INTEGER NOT NULL DEFAULT 0,
    "suppressed_runs" INTEGER NOT NULL DEFAULT 0,
    "last_suppressed_at" TIMESTAMP(3),
    "auto_approved_by_user_id" TEXT,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "last_run_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_workflows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "automation_runs" (
    "id" TEXT NOT NULL,
    "workflow_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "subject" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "dry_run" BOOLEAN NOT NULL DEFAULT false,
    "steps" JSONB NOT NULL DEFAULT '[]',
    "step_index" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "locked_until" TIMESTAMP(3),
    "approval_requested_at" TIMESTAMP(3),
    "origin_run_id" TEXT,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "automation_workflows_organisation_id_project_id_enabled_idx" ON "automation_workflows"("organisation_id", "project_id", "enabled");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "automation_workflows_database_config_id_idx" ON "automation_workflows"("database_config_id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "automation_runs_workflow_id_event_key_key" ON "automation_runs"("workflow_id", "event_key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "automation_runs_scope_created_at_idx" ON "automation_runs"("organisation_id", "project_id", "database_config_id", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "automation_runs_workflow_id_created_at_idx" ON "automation_runs"("workflow_id", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "automation_runs_status_next_attempt_at_idx" ON "automation_runs"("status", "next_attempt_at");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "automation_workflows" ADD CONSTRAINT "automation_workflows_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "automation_workflows" ADD CONSTRAINT "automation_workflows_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_workflow_id_fkey" FOREIGN KEY ("workflow_id") REFERENCES "automation_workflows"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
