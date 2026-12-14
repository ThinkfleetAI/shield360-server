-- SHIELD: model testing and oversight (NAIC AI Risk Evaluation Supplement,
-- Exhibit C items 10, 10a, 11, 13 and 14; Exhibit B 3j), per database config
-- (environment) and AI inventory asset key: validations and tests with a
-- second-person sign-off, drift measurements (population stability index),
-- material changes that set revalidation due, the revalidation cadence,
-- compliance reviews, regulatory actions and consumer complaints. No consumer
-- data: the unfair discrimination test keeps per-group counts and score
-- statistics, a drift measurement keeps bin proportions, and a complaint
-- keeps only the complaint system's reference.

-- CreateTable
CREATE TABLE "model_validation" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "validated_on" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "performed_by" TEXT NOT NULL DEFAULT '',
    "independent" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scope_other" TEXT NOT NULL DEFAULT '',
    "methodology" TEXT NOT NULL DEFAULT '',
    "results" TEXT NOT NULL DEFAULT '',
    "material_differences" BOOLEAN NOT NULL DEFAULT false,
    "material_differences_notes" TEXT NOT NULL DEFAULT '',
    "decision" TEXT,
    "decision_notes" TEXT NOT NULL DEFAULT '',
    "finding_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "attachments" JSONB NOT NULL DEFAULT '[]',
    "discrimination" JSONB,
    "proxy" JSONB,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "submitted_by_user_id" TEXT,
    "submitted_at" TIMESTAMP(3),
    "signed_off_by_user_id" TEXT,
    "signed_off_at" TIMESTAMP(3),
    "sign_off_notes" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "model_validation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_monitoring_entry" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "measured_on" DATE NOT NULL,
    "metric" TEXT NOT NULL DEFAULT 'psi',
    "variable" TEXT NOT NULL DEFAULT '',
    "value" DOUBLE PRECISION NOT NULL,
    "warn_at" DOUBLE PRECISION NOT NULL,
    "act_at" DOUBLE PRECISION NOT NULL,
    "level" TEXT NOT NULL,
    "baseline_label" TEXT NOT NULL DEFAULT '',
    "current_label" TEXT NOT NULL DEFAULT '',
    "bins" JSONB NOT NULL DEFAULT '[]',
    "notes" TEXT NOT NULL DEFAULT '',
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "model_monitoring_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_material_change" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "changed_on" DATE NOT NULL,
    "kinds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "description" TEXT NOT NULL DEFAULT '',
    "revalidate_by" DATE NOT NULL,
    "resolved_by_validation_id" TEXT,
    "resolved_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "model_material_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_validation_cadence" (
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "months" INTEGER NOT NULL DEFAULT 12,
    "revalidate_days" INTEGER NOT NULL DEFAULT 30,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "model_validation_cadence_pkey" PRIMARY KEY ("database_config_id","asset_key")
);

-- CreateTable
CREATE TABLE "model_compliance_review" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "reviewed_on" DATE NOT NULL,
    "reviewer" TEXT NOT NULL DEFAULT '',
    "laws" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "laws_other" TEXT NOT NULL DEFAULT '',
    "conclusion" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "finding_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "model_compliance_review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_regulatory_action" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "action_type" TEXT NOT NULL,
    "jurisdiction" TEXT NOT NULL DEFAULT '',
    "opened_on" DATE NOT NULL,
    "closed_on" DATE,
    "status" TEXT NOT NULL DEFAULT 'open',
    "reference" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_regulatory_action_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_consumer_complaint" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "external_ref" TEXT NOT NULL,
    "received_on" DATE NOT NULL,
    "category" TEXT NOT NULL,
    "outcome" TEXT NOT NULL DEFAULT 'pending',
    "remediation" TEXT NOT NULL DEFAULT '',
    "resolved_on" DATE,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_consumer_complaint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "model_validation_config_asset_idx" ON "model_validation"("database_config_id", "asset_key");

-- CreateIndex
CREATE INDEX "model_validation_config_status_idx" ON "model_validation"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "model_monitoring_entry_config_asset_idx" ON "model_monitoring_entry"("database_config_id", "asset_key");

-- CreateIndex
CREATE INDEX "model_material_change_config_asset_idx" ON "model_material_change"("database_config_id", "asset_key");

-- CreateIndex
CREATE INDEX "model_compliance_review_config_asset_idx" ON "model_compliance_review"("database_config_id", "asset_key");

-- CreateIndex
CREATE INDEX "ai_regulatory_action_config_asset_idx" ON "ai_regulatory_action"("database_config_id", "asset_key");

-- CreateIndex
CREATE UNIQUE INDEX "ai_consumer_complaint_config_asset_ref_key" ON "ai_consumer_complaint"("database_config_id", "asset_key", "external_ref");

-- AddForeignKey
ALTER TABLE "model_validation" ADD CONSTRAINT "model_validation_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_monitoring_entry" ADD CONSTRAINT "model_monitoring_entry_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_material_change" ADD CONSTRAINT "model_material_change_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_validation_cadence" ADD CONSTRAINT "model_validation_cadence_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_compliance_review" ADD CONSTRAINT "model_compliance_review_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_regulatory_action" ADD CONSTRAINT "ai_regulatory_action_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_consumer_complaint" ADD CONSTRAINT "ai_consumer_complaint_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

