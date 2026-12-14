-- SHIELD: NAIC AIS Program (AI Risk Evaluation Supplement, Exhibit B) — the
-- organisation's filing profile, program documents and their approval history,
-- governance bodies (linked from management reviews), accountable roles and
-- subject-matter experts, training programmes and imported completions, and
-- the Exhibit B answers. All organisation-scoped.

-- AlterTable
ALTER TABLE "management_review" ADD COLUMN     "ais_committee_id" TEXT;

-- CreateTable
CREATE TABLE "naic_filing_profile" (
    "organisation_id" TEXT NOT NULL,
    "company_legal_name" TEXT NOT NULL DEFAULT '',
    "group_name" TEXT NOT NULL DEFAULT '',
    "naic_company_code" TEXT NOT NULL DEFAULT '',
    "naic_group_code" TEXT NOT NULL DEFAULT '',
    "contact_name" TEXT NOT NULL DEFAULT '',
    "contact_title" TEXT NOT NULL DEFAULT '',
    "contact_email" TEXT NOT NULL DEFAULT '',
    "contact_phone" TEXT NOT NULL DEFAULT '',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "naic_filing_profile_pkey" PRIMARY KEY ("organisation_id")
);

-- CreateTable
CREATE TABLE "ais_program_document" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "series_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "adopted_on" DATE,
    "approved_by_body" TEXT NOT NULL DEFAULT '',
    "approved_by_name" TEXT NOT NULL DEFAULT '',
    "approved_by_committee_id" TEXT,
    "governs" TEXT NOT NULL DEFAULT '',
    "review_frequency_months" INTEGER NOT NULL DEFAULT 12,
    "next_review_on" DATE,
    "last_reviewed_on" DATE,
    "location" TEXT NOT NULL DEFAULT '',
    "sections" JSONB NOT NULL DEFAULT '[]',
    "review_alerted_for" DATE,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ais_program_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ais_program_document_event" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "approved_by_body" TEXT NOT NULL DEFAULT '',
    "approved_by_name" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "actor_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ais_program_document_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ais_committee" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'management_committee',
    "charter" TEXT NOT NULL DEFAULT '',
    "charter_document_id" TEXT,
    "members" JSONB NOT NULL DEFAULT '[]',
    "meeting_cadence" TEXT NOT NULL DEFAULT '',
    "board_reporting" TEXT NOT NULL DEFAULT 'none',
    "last_board_report_on" DATE,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ais_committee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ais_program_person" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "area" TEXT NOT NULL DEFAULT '',
    "contact" TEXT NOT NULL DEFAULT '',
    "committee_id" TEXT,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ais_program_person_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ais_training_programme" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "audience" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "document_id" TEXT,
    "prohibited_practices_ref" TEXT NOT NULL DEFAULT '',
    "frequency_months" INTEGER,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ais_training_programme_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ais_training_completion" (
    "id" TEXT NOT NULL,
    "programme_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "person" TEXT NOT NULL,
    "email" TEXT NOT NULL DEFAULT '',
    "person_key" TEXT NOT NULL,
    "completed_on" DATE NOT NULL,
    "import_batch_id" TEXT NOT NULL,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ais_training_completion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "naic_exhibit_b_answer" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "form" TEXT NOT NULL,
    "item_id" TEXT NOT NULL,
    "document_refs" JSONB NOT NULL DEFAULT '[]',
    "evidence_refs" JSONB NOT NULL DEFAULT '[]',
    "text" TEXT NOT NULL DEFAULT '',
    "draft" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "naic_exhibit_b_answer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ais_program_document_org_kind_idx" ON "ais_program_document"("organisation_id", "kind");

-- CreateIndex
CREATE INDEX "ais_program_document_org_series_idx" ON "ais_program_document"("organisation_id", "series_id");

-- CreateIndex
CREATE INDEX "ais_program_document_status_review_idx" ON "ais_program_document"("status", "next_review_on");

-- CreateIndex
CREATE INDEX "ais_program_document_event_doc_created_idx" ON "ais_program_document_event"("document_id", "created_at");

-- CreateIndex
CREATE INDEX "ais_committee_org_idx" ON "ais_committee"("organisation_id");

-- CreateIndex
CREATE INDEX "ais_program_person_org_kind_idx" ON "ais_program_person"("organisation_id", "kind");

-- CreateIndex
CREATE INDEX "ais_training_programme_org_idx" ON "ais_training_programme"("organisation_id");

-- CreateIndex
CREATE INDEX "ais_training_completion_org_person_idx" ON "ais_training_completion"("organisation_id", "person_key");

-- CreateIndex
CREATE UNIQUE INDEX "ais_training_completion_unique" ON "ais_training_completion"("programme_id", "person_key", "completed_on");

-- CreateIndex
CREATE UNIQUE INDEX "naic_exhibit_b_answer_org_form_item_key" ON "naic_exhibit_b_answer"("organisation_id", "form", "item_id");

-- AddForeignKey
ALTER TABLE "management_review" ADD CONSTRAINT "management_review_ais_committee_id_fkey" FOREIGN KEY ("ais_committee_id") REFERENCES "ais_committee"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "naic_filing_profile" ADD CONSTRAINT "naic_filing_profile_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ais_program_document" ADD CONSTRAINT "ais_program_document_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ais_program_document_event" ADD CONSTRAINT "ais_program_document_event_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "ais_program_document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ais_program_document_event" ADD CONSTRAINT "ais_program_document_event_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ais_committee" ADD CONSTRAINT "ais_committee_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ais_program_person" ADD CONSTRAINT "ais_program_person_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ais_training_programme" ADD CONSTRAINT "ais_training_programme_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ais_training_completion" ADD CONSTRAINT "ais_training_completion_programme_id_fkey" FOREIGN KEY ("programme_id") REFERENCES "ais_training_programme"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ais_training_completion" ADD CONSTRAINT "ais_training_completion_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "naic_exhibit_b_answer" ADD CONSTRAINT "naic_exhibit_b_answer_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

