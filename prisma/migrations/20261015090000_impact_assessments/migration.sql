-- SHIELD: AI system impact assessments (ISO/IEC 42001 A.5.2–A.5.5, EU AI Act
-- Art. 26/27), per database config (environment) and AI inventory asset.
-- Each version keeps the facts pre-filled from what was observed (counts and
-- ids, never names), frozen at approval, and what people judged: purpose and
-- context, affected groups, harms with likelihood, severity and residual
-- risk, mitigations, oversight, societal impact and the decision. A later
-- approved version supersedes the earlier one; every version is kept. Each
-- step (who, when, from which status to which, the names of the fields
-- changed) is a row in impact_assessment_event; the text stays on the
-- assessment.

-- CreateTable
CREATE TABLE "impact_assessment" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "asset_type" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "period_days" INTEGER NOT NULL DEFAULT 30,
    "facts" JSONB,
    "facts_at" TIMESTAMP(3),
    "facts_frozen_at" TIMESTAMP(3),
    "purpose" TEXT NOT NULL DEFAULT '',
    "context" TEXT NOT NULL DEFAULT '',
    "affected_groups" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "affected_notes" TEXT NOT NULL DEFAULT '',
    "harms" JSONB NOT NULL DEFAULT '[]',
    "mitigations" JSONB NOT NULL DEFAULT '[]',
    "mitigation_notes" TEXT NOT NULL DEFAULT '',
    "residual_risk" TEXT,
    "residual_notes" TEXT NOT NULL DEFAULT '',
    "oversight" TEXT,
    "oversight_notes" TEXT NOT NULL DEFAULT '',
    "societal_impact" TEXT,
    "societal_notes" TEXT NOT NULL DEFAULT '',
    "decision" TEXT,
    "decision_notes" TEXT NOT NULL DEFAULT '',
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "submitted_by_user_id" TEXT,
    "submitted_at" TIMESTAMP(3),
    "approved_by_user_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "next_review_date" DATE,
    "superseded_at" TIMESTAMP(3),
    "superseded_by_id" TEXT,
    "risk_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "overdue_alerted_for" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "impact_assessment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "impact_assessment_event" (
    "id" TEXT NOT NULL,
    "assessment_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "changed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "actor_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "impact_assessment_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "impact_assessment_config_asset_version_key" ON "impact_assessment"("database_config_id", "asset_key", "version");

-- CreateIndex
CREATE INDEX "impact_assessment_config_status_idx" ON "impact_assessment"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "impact_assessment_status_review_idx" ON "impact_assessment"("status", "next_review_date");

-- CreateIndex
CREATE INDEX "impact_assessment_event_assessment_created_idx" ON "impact_assessment_event"("assessment_id", "created_at");

-- CreateIndex
CREATE INDEX "impact_assessment_event_config_created_idx" ON "impact_assessment_event"("database_config_id", "created_at");

-- AddForeignKey
ALTER TABLE "impact_assessment" ADD CONSTRAINT "impact_assessment_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "impact_assessment_event" ADD CONSTRAINT "impact_assessment_event_assessment_id_fkey" FOREIGN KEY ("assessment_id") REFERENCES "impact_assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "impact_assessment_event" ADD CONSTRAINT "impact_assessment_event_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: the permission to write, submit and approve impact assessments,
-- granted the way the findings' was: administrators and compliance officers
-- (owners hold "*"). Everyone who may read the controls sees the assessments;
-- an Auditor reads them and changes nothing.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'compliance.impact.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('compliance.impact.manage' = ANY("permissions"));
