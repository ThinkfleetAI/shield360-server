-- SHIELD: third-party vendor oversight. Additive only: two new tables, one
-- record per vendor in an environment (keyed by the AI inventory's vendor key)
-- and the organisation's vendor procurement standard, every version kept.
-- Foreign keys cascade from the database config and the organisation. Nothing
-- existing is altered, and no row is read or written by this migration.
-- Documents are references only, never files.

-- CreateTable
CREATE TABLE "ai_vendor" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "vendor_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'manual',
    "category" TEXT NOT NULL,
    "professional_service" TEXT NOT NULL DEFAULT '',
    "material" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'active',
    "status_reason" TEXT NOT NULL DEFAULT '',
    "services" TEXT NOT NULL DEFAULT '',
    "relationship_owner" TEXT NOT NULL DEFAULT '',
    "asset_keys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "systems" JSONB NOT NULL DEFAULT '[]',
    "contract_start" DATE,
    "contract_end" DATE,
    "renewal_date" DATE,
    "auto_renews" BOOLEAN NOT NULL DEFAULT false,
    "audit_rights" BOOLEAN,
    "regulatory_cooperation" BOOLEAN,
    "data_use_restrictions" BOOLEAN,
    "model_change_notice" BOOLEAN,
    "subcontractors_disclosed" BOOLEAN,
    "subcontractors" TEXT NOT NULL DEFAULT '',
    "questionnaire_date" DATE,
    "questionnaire_result" TEXT,
    "assurance_reports" JSONB NOT NULL DEFAULT '[]',
    "model_docs_received_at" DATE,
    "validation_evidence_at" DATE,
    "insurance_coverage" TEXT NOT NULL DEFAULT '',
    "insurance_expires_at" DATE,
    "risk_rating" TEXT,
    "risk_reason" TEXT NOT NULL DEFAULT '',
    "review_cadence_months" INTEGER NOT NULL DEFAULT 12,
    "last_reviewed_at" DATE,
    "next_review_at" DATE,
    "finding_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "documents" JSONB NOT NULL DEFAULT '[]',
    "review_alerted_for" DATE,
    "expiry_alerted_for" DATE,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_procurement_standard" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "requirements" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "material_only" BOOLEAN NOT NULL DEFAULT false,
    "questionnaire_max_age_months" INTEGER NOT NULL DEFAULT 12,
    "expiring_within_days" INTEGER NOT NULL DEFAULT 60,
    "summary" TEXT NOT NULL DEFAULT '',
    "document_name" TEXT NOT NULL DEFAULT '',
    "document_location" TEXT NOT NULL DEFAULT '',
    "effective_date" DATE,
    "drafted_by_user_id" TEXT,
    "approved_by_user_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vendor_procurement_standard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_vendor_database_config_id_vendor_key_key" ON "ai_vendor"("database_config_id", "vendor_key");

-- CreateIndex
CREATE INDEX "ai_vendor_database_config_id_status_idx" ON "ai_vendor"("database_config_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_procurement_standard_organisation_id_version_key" ON "vendor_procurement_standard"("organisation_id", "version");

-- AddForeignKey
ALTER TABLE "ai_vendor" ADD CONSTRAINT "ai_vendor_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_procurement_standard" ADD CONSTRAINT "vendor_procurement_standard_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
