-- SHIELD: security cases and the review queue. Additive only: five new tables.
-- Cases keep who they are about as a keyed hash and an encrypted name; review
-- items keep a reference and metadata, never content.

-- CreateTable
CREATE TABLE "security_cases" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "severity" TEXT NOT NULL DEFAULT 'medium',
    "status" TEXT NOT NULL DEFAULT 'new',
    "dismiss_reason" TEXT,
    "resolution" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT 'manual',
    "assignee_user_id" TEXT,
    "sla_due_at" TIMESTAMP(3) NOT NULL,
    "sla_breach_alerted_at" TIMESTAMP(3),
    "subject_type" TEXT,
    "subject_hash" TEXT,
    "subject_sealed" TEXT,
    "risk_score" INTEGER NOT NULL DEFAULT 0,
    "detection_rule_id" TEXT,
    "template_key" TEXT,
    "auto_key" TEXT,
    "finding_id" TEXT,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "security_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_case_evidence" (
    "id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3),
    "facts" JSONB NOT NULL DEFAULT '{}',
    "added_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_case_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "security_case_events" (
    "id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT,
    "changed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "body" TEXT NOT NULL DEFAULT '',
    "actor_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_case_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_sampling_policies" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL,
    "rate_per_ten_thousand" INTEGER NOT NULL DEFAULT 100,
    "max_per_run" INTEGER NOT NULL DEFAULT 20,
    "sla_hours" INTEGER NOT NULL DEFAULT 72,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "last_run_at" TIMESTAMP(3),
    "next_run_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "review_sampling_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_items" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "policy_id" TEXT,
    "source" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "subject_type" TEXT,
    "subject_hash" TEXT,
    "subject_sealed" TEXT,
    "facts" JSONB NOT NULL DEFAULT '{}',
    "content_stored" BOOLEAN NOT NULL DEFAULT false,
    "risk_score" INTEGER NOT NULL DEFAULT 0,
    "due_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "outcome" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "reviewer_user_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "case_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "review_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "security_case_config_status_idx" ON "security_cases"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "security_case_status_due_idx" ON "security_cases"("status", "sla_due_at");

-- CreateIndex
CREATE INDEX "security_case_config_auto_idx" ON "security_cases"("database_config_id", "auto_key");

-- CreateIndex
CREATE INDEX "security_case_evidence_config_ref_idx" ON "security_case_evidence"("database_config_id", "kind", "ref");

-- CreateIndex
CREATE UNIQUE INDEX "security_case_evidence_case_ref_key" ON "security_case_evidence"("case_id", "kind", "ref");

-- CreateIndex
CREATE INDEX "security_case_event_case_created_idx" ON "security_case_events"("case_id", "created_at");

-- CreateIndex
CREATE INDEX "review_sampling_policy_config_idx" ON "review_sampling_policies"("database_config_id");

-- CreateIndex
CREATE INDEX "review_sampling_policy_due_idx" ON "review_sampling_policies"("enabled", "next_run_at");

-- CreateIndex
CREATE INDEX "review_item_config_status_due_idx" ON "review_items"("database_config_id", "status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "review_item_config_source_ref_key" ON "review_items"("database_config_id", "source", "ref");

-- AddForeignKey
ALTER TABLE "security_cases" ADD CONSTRAINT "security_cases_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_case_evidence" ADD CONSTRAINT "security_case_evidence_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "security_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_case_evidence" ADD CONSTRAINT "security_case_evidence_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_case_events" ADD CONSTRAINT "security_case_events_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "security_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "security_case_events" ADD CONSTRAINT "security_case_events_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_sampling_policies" ADD CONSTRAINT "review_sampling_policies_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_policy_id_fkey" FOREIGN KEY ("policy_id") REFERENCES "review_sampling_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

