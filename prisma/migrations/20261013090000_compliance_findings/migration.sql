-- SHIELD: findings (ISO/IEC 42001 clause 10.2 nonconformities) and their
-- corrective actions, per database config (environment). Each finding keeps
-- its source, linked framework controls and optional AI risk, a short title
-- and description, severity, owner, due date and what was recorded at each
-- step of the workflow. Each step (who, when, from which status to which, the
-- names of the fields set) is a row in compliance_finding_event; the free text
-- stays on the finding.

-- CreateTable
CREATE TABLE "compliance_finding" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "framework" TEXT NOT NULL DEFAULT '',
    "control_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "risk_id" TEXT,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "severity" TEXT NOT NULL DEFAULT 'medium',
    "owner" TEXT NOT NULL DEFAULT '',
    "due_date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "containment" TEXT NOT NULL DEFAULT '',
    "root_cause" TEXT NOT NULL DEFAULT '',
    "action_plan" TEXT NOT NULL DEFAULT '',
    "action_done_at" TIMESTAMP(3),
    "effectiveness_review_at" TIMESTAMP(3),
    "effectiveness_basis" TEXT,
    "effectiveness_reason" TEXT NOT NULL DEFAULT '',
    "acceptance_justification" TEXT NOT NULL DEFAULT '',
    "acceptance_approver" TEXT NOT NULL DEFAULT '',
    "suggestion_key" TEXT,
    "overdue_alerted_for" DATE,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "compliance_finding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "compliance_finding_event" (
    "id" TEXT NOT NULL,
    "finding_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "changed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "basis" TEXT,
    "actor_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "compliance_finding_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "compliance_finding_config_status_idx" ON "compliance_finding"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "compliance_finding_status_due_idx" ON "compliance_finding"("status", "due_date");

-- CreateIndex
CREATE INDEX "compliance_finding_event_finding_created_idx" ON "compliance_finding_event"("finding_id", "created_at");

-- CreateIndex
CREATE INDEX "compliance_finding_event_config_created_idx" ON "compliance_finding_event"("database_config_id", "created_at");

-- AddForeignKey
ALTER TABLE "compliance_finding" ADD CONSTRAINT "compliance_finding_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_finding" ADD CONSTRAINT "compliance_finding_risk_id_fkey" FOREIGN KEY ("risk_id") REFERENCES "ai_risks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_finding_event" ADD CONSTRAINT "compliance_finding_event_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "compliance_finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "compliance_finding_event" ADD CONSTRAINT "compliance_finding_event_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: the permission to raise findings and move them through the
-- workflow, granted the way the Statement of Applicability's was:
-- administrators and compliance officers (owners hold "*"). Everyone who may
-- read the controls sees the findings; an Auditor reads them and changes
-- nothing.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'compliance.findings.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('compliance.findings.manage' = ANY("permissions"));
