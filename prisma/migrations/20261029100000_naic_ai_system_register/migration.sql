-- SHIELD: NAIC AI system register. What an insurer records about each AI
-- system or model in a database config, by its AI inventory key, to answer
-- the NAIC AI Risk Evaluation Supplement (operation areas, lines of business,
-- model types, decision role, consumer and financial impact, development and
-- vendor, limitations, model risks, the tiering questionnaire, an analyst's
-- tier override and the residual risk), and the organisation's materiality
-- threshold and risk criteria. Additive only: two new tables.

-- CreateTable
CREATE TABLE "ai_system_profiles" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "registered" BOOLEAN NOT NULL DEFAULT false,
    "kind" TEXT NOT NULL DEFAULT 'system',
    "name" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "parent_key" TEXT,
    "operation_areas" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lines_of_business" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "model_types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "agentic_objectives" TEXT NOT NULL DEFAULT '',
    "agentic_actions" TEXT NOT NULL DEFAULT '',
    "decision_role" TEXT,
    "direct_consumer_impact" BOOLEAN,
    "consumer_impact_detail" TEXT NOT NULL DEFAULT '',
    "material_financial_impact" BOOLEAN,
    "financial_impact_basis" TEXT NOT NULL DEFAULT '',
    "financial_statement_effect" TEXT NOT NULL DEFAULT '',
    "version" TEXT NOT NULL DEFAULT '',
    "implementation_date" DATE,
    "production_status" TEXT,
    "development" TEXT,
    "vendor_key" TEXT,
    "vendor_name" TEXT NOT NULL DEFAULT '',
    "purchased" BOOLEAN,
    "built_for_company" BOOLEAN,
    "modifiable" BOOLEAN,
    "training" TEXT,
    "limitations" TEXT NOT NULL DEFAULT '',
    "model_risks" TEXT NOT NULL DEFAULT '',
    "human_in_loop" BOOLEAN,
    "error_handling" TEXT NOT NULL DEFAULT '',
    "tiering" JSONB NOT NULL DEFAULT '{}',
    "risk_override" TEXT,
    "risk_override_reason" TEXT NOT NULL DEFAULT '',
    "risk_override_by_user_id" TEXT,
    "risk_override_at" TIMESTAMP(3),
    "residual_risk" TEXT,
    "residual_rationale" TEXT NOT NULL DEFAULT '',
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_system_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_risk_methodology" (
    "organisation_id" TEXT NOT NULL,
    "materiality_amount" DECIMAL(20,2),
    "materiality_currency" TEXT NOT NULL DEFAULT 'USD',
    "materiality_basis" TEXT NOT NULL DEFAULT '',
    "materiality_set_by" TEXT NOT NULL DEFAULT '',
    "materiality_set_on" DATE,
    "risk_criteria" TEXT NOT NULL DEFAULT '',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_risk_methodology_pkey" PRIMARY KEY ("organisation_id")
);

-- CreateIndex
CREATE INDEX "ai_system_profiles_database_config_id_idx" ON "ai_system_profiles"("database_config_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_system_profiles_database_config_id_asset_key_key" ON "ai_system_profiles"("database_config_id", "asset_key");

-- AddForeignKey
ALTER TABLE "ai_system_profiles" ADD CONSTRAINT "ai_system_profiles_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_risk_methodology" ADD CONSTRAINT "ai_risk_methodology_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

