-- SHIELD: internal audits (ISO/IEC 42001 clause 9.2) and management reviews
-- (clause 9.3), per database config (environment). An internal audit keeps
-- its scope (a framework and its controls), criteria, planned date, lead
-- auditor, independence and status, with a conclusion per control in scope;
-- a nonconformity can raise a finding, which records where it came from. A
-- management review keeps its period, meeting date, attendees (user ids and a
-- few external names), the reviewers' notes, its decisions and actions, and
-- the generated input pack (counts and ids only) as it stood at sign-off.

-- AlterTable
ALTER TABLE "compliance_finding" ADD COLUMN     "source_record_id" TEXT;

-- CreateTable
CREATE TABLE "management_system_settings" (
    "database_config_id" TEXT NOT NULL,
    "review_interval_months" INTEGER NOT NULL DEFAULT 12,
    "audit_frequency_months" INTEGER NOT NULL DEFAULT 12,
    "review_overdue_alerted_for" DATE,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "management_system_settings_pkey" PRIMARY KEY ("database_config_id")
);

-- CreateTable
CREATE TABLE "internal_audit" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "framework" TEXT NOT NULL,
    "control_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scope" TEXT NOT NULL DEFAULT '',
    "criteria" TEXT NOT NULL DEFAULT '',
    "planned_date" DATE NOT NULL,
    "lead_auditor_user_id" TEXT,
    "lead_auditor_name" TEXT NOT NULL DEFAULT '',
    "independence_conflicts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "independence_override_reason" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'planned',
    "summary" TEXT NOT NULL DEFAULT '',
    "started_at" TIMESTAMP(3),
    "started_by_user_id" TEXT,
    "reported_at" TIMESTAMP(3),
    "reported_by_user_id" TEXT,
    "overdue_alerted_for" DATE,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "internal_audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "internal_audit_conclusion" (
    "id" TEXT NOT NULL,
    "audit_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "control_id" TEXT NOT NULL,
    "conclusion" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "finding_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "internal_audit_conclusion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "management_review" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "period_from" DATE NOT NULL,
    "period_to" DATE NOT NULL,
    "meeting_date" DATE NOT NULL,
    "attendee_user_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "external_attendees" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'draft',
    "issues_changes" TEXT NOT NULL DEFAULT '',
    "interested_parties" TEXT NOT NULL DEFAULT '',
    "improvement_opportunities" TEXT NOT NULL DEFAULT '',
    "input_pack" JSONB,
    "input_pack_generated_at" TIMESTAMP(3),
    "held_at" TIMESTAMP(3),
    "held_by_user_id" TEXT,
    "signed_off_at" TIMESTAMP(3),
    "signed_off_by_user_id" TEXT,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "management_review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "management_review_action" (
    "id" TEXT NOT NULL,
    "review_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'improvement',
    "description" TEXT NOT NULL,
    "owner" TEXT NOT NULL DEFAULT '',
    "due_date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "finding_id" TEXT,
    "completed_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "management_review_action_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "internal_audit_config_planned_idx" ON "internal_audit"("database_config_id", "planned_date");

-- CreateIndex
CREATE INDEX "internal_audit_status_planned_idx" ON "internal_audit"("status", "planned_date");

-- CreateIndex
CREATE INDEX "internal_audit_conclusion_config_control_idx" ON "internal_audit_conclusion"("database_config_id", "control_id");

-- CreateIndex
CREATE UNIQUE INDEX "internal_audit_conclusion_audit_control_key" ON "internal_audit_conclusion"("audit_id", "control_id");

-- CreateIndex
CREATE INDEX "management_review_config_meeting_idx" ON "management_review"("database_config_id", "meeting_date");

-- CreateIndex
CREATE INDEX "management_review_action_review_created_idx" ON "management_review_action"("review_id", "created_at");

-- CreateIndex
CREATE INDEX "management_review_action_config_status_idx" ON "management_review_action"("database_config_id", "status");

-- AddForeignKey
ALTER TABLE "management_system_settings" ADD CONSTRAINT "management_system_settings_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "internal_audit" ADD CONSTRAINT "internal_audit_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "internal_audit_conclusion" ADD CONSTRAINT "internal_audit_conclusion_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "internal_audit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "internal_audit_conclusion" ADD CONSTRAINT "internal_audit_conclusion_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "internal_audit_conclusion" ADD CONSTRAINT "internal_audit_conclusion_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "compliance_finding"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "management_review" ADD CONSTRAINT "management_review_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "management_review_action" ADD CONSTRAINT "management_review_action_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "management_review"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "management_review_action" ADD CONSTRAINT "management_review_action_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "management_review_action" ADD CONSTRAINT "management_review_action_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "compliance_finding"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- SHIELD: the permission to plan and record internal audits and management
-- reviews, granted the way the findings' was: administrators and compliance
-- officers (owners hold "*"). Everyone who may read the controls sees them;
-- an Auditor reads them and changes nothing.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'compliance.reviews.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('compliance.reviews.manage' = ANY("permissions"));
