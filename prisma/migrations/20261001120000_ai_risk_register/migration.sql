-- SHIELD: the AI risk register. Risks people enter by hand and risks the risk
-- scan derives from observed findings, per database config, with their
-- likelihood, impact, treatment, owner, acceptance and a summary of the
-- evidence. The settings table holds the score threshold that raises
-- risk.threshold and which assets were above it at the last scan.

-- CreateTable
CREATE TABLE "ai_risks" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL,
    "likelihood" INTEGER NOT NULL,
    "impact" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "treatment" TEXT,
    "treatment_plan" TEXT NOT NULL DEFAULT '',
    "owner" TEXT NOT NULL DEFAULT '',
    "review_date" TIMESTAMP(3),
    "asset_keys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source" TEXT NOT NULL DEFAULT 'manual',
    "auto_key" TEXT,
    "evidence" JSONB,
    "evidence_last_at" TIMESTAMP(3),
    "accepted_by_user_id" TEXT,
    "accepted_at" TIMESTAMP(3),
    "acceptance_expires_at" TIMESTAMP(3),
    "acceptance_rationale" TEXT NOT NULL DEFAULT '',
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),

    CONSTRAINT "ai_risks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_risk_settings" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "score_threshold" INTEGER NOT NULL DEFAULT 70,
    "last_scan_at" TIMESTAMP(3),
    "assets_above_threshold" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_risk_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_risks_database_config_id_status_idx" ON "ai_risks"("database_config_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ai_risks_database_config_id_auto_key_key" ON "ai_risks"("database_config_id", "auto_key");

-- CreateIndex
CREATE UNIQUE INDEX "ai_risk_settings_database_config_id_key" ON "ai_risk_settings"("database_config_id");

-- AddForeignKey
ALTER TABLE "ai_risks" ADD CONSTRAINT "ai_risks_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_risk_settings" ADD CONSTRAINT "ai_risk_settings_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The roles Shield360 ships gain the new permissions, as the AI inventory's
-- did: everyone who may read the inventory may read the risk register;
-- administrators and compliance officers maintain it (owners hold "*").
UPDATE "roles"
SET "permissions" = array_append("permissions", 'risk.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('risk.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'risk.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('risk.manage' = ANY("permissions"));
