-- SHIELD: EU AI Act (Regulation (EU) 2024/1689) coverage. Per database config
-- (environment): the organisation's roles, each AI system's classification and
-- Art. 50 transparency checklist, the Art. 73 serious incident register and the
-- Art. 4 AI literacy records; the Art. 5 screening on AI requests and the
-- Art. 27 sections of the impact assessment. Existing permissions are reused
-- (compliance.read, compliance.soa.manage, compliance.findings.manage), so no
-- role is changed.

-- AlterTable
ALTER TABLE "ai_intake_request" ADD COLUMN     "prohibited_screening" JSONB;

-- AlterTable
ALTER TABLE "impact_assessment" ADD COLUMN     "fria_governance" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "fria_notification" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "fria_usage" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "fundamental_rights" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "eu_ai_act_profile" (
    "database_config_id" TEXT NOT NULL,
    "roles" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "public_body" BOOLEAN NOT NULL DEFAULT false,
    "outside_eu" BOOLEAN NOT NULL DEFAULT false,
    "gpai_systemic_risk" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "eu_ai_act_profile_pkey" PRIMARY KEY ("database_config_id")
);

-- CreateTable
CREATE TABLE "eu_ai_act_system" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "risk_class" TEXT NOT NULL DEFAULT 'unclassified',
    "system_role" TEXT NOT NULL DEFAULT 'deployer',
    "annex_iii_area" TEXT,
    "annex_i" BOOLEAN NOT NULL DEFAULT false,
    "credit_or_insurance" BOOLEAN NOT NULL DEFAULT false,
    "rationale" TEXT NOT NULL DEFAULT '',
    "transparency" JSONB NOT NULL DEFAULT '{}',
    "eu_database_id" TEXT NOT NULL DEFAULT '',
    "doc_refs" JSONB NOT NULL DEFAULT '{}',
    "reviewed_at" TIMESTAMP(3),
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "eu_ai_act_system_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_serious_incident" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_name" TEXT NOT NULL DEFAULT '',
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL,
    "widespread" BOOLEAN NOT NULL DEFAULT false,
    "reporter_role" TEXT NOT NULL DEFAULT 'deployer',
    "aware_at" TIMESTAMP(3) NOT NULL,
    "deadline_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "provider_informed_at" TIMESTAMP(3),
    "initial_report_at" TIMESTAMP(3),
    "report_sent_at" TIMESTAMP(3),
    "authority" TEXT NOT NULL DEFAULT '',
    "reference" TEXT NOT NULL DEFAULT '',
    "corrective_action" TEXT NOT NULL DEFAULT '',
    "overdue_alerted_for" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_serious_incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_literacy_record" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'training',
    "course" TEXT NOT NULL,
    "completed_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3),
    "evidence_ref" TEXT NOT NULL DEFAULT '',
    "recorded_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_literacy_record_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "eu_ai_act_system_config_asset_key" ON "eu_ai_act_system"("database_config_id", "asset_key");

-- CreateIndex
CREATE INDEX "ai_serious_incident_config_status_idx" ON "ai_serious_incident"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "ai_serious_incident_status_deadline_idx" ON "ai_serious_incident"("status", "deadline_at");

-- CreateIndex
CREATE INDEX "ai_literacy_record_config_user_idx" ON "ai_literacy_record"("database_config_id", "user_id");

-- AddForeignKey
ALTER TABLE "eu_ai_act_profile" ADD CONSTRAINT "eu_ai_act_profile_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eu_ai_act_system" ADD CONSTRAINT "eu_ai_act_system_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_serious_incident" ADD CONSTRAINT "ai_serious_incident_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_literacy_record" ADD CONSTRAINT "ai_literacy_record_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

