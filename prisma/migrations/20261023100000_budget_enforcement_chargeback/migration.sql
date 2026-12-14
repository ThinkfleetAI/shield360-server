-- SHIELD: budget enforcement and chargeback. Additive only.
--
-- budgets.enforcement: warn / throttle / block at percentages of the amount,
-- with a grace margin; {} keeps a budget alert-only, as every existing one is.
-- budget_overrides: requests to lift enforcement for a while, and decisions.
-- cost_centres, cost_centre_mappings, cost_allocation_rules and
-- chargeback_settings: showback and chargeback statements.

-- AlterTable
ALTER TABLE "budgets" ADD COLUMN "enforcement" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "budget_overrides" (
    "id" TEXT NOT NULL,
    "budget_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "subject_person" TEXT,
    "requested_by_user_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "requested_minutes" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "starts_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "budget_overrides_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_centres" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "owner_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cost_centres_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_centre_mappings" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "cost_centre_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cost_centre_mappings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cost_allocation_rules" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "project_id" TEXT,
    "method" TEXT NOT NULL,
    "targets" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cost_allocation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chargeback_settings" (
    "organisation_id" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'showback',
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chargeback_settings_pkey" PRIMARY KEY ("organisation_id")
);

-- CreateIndex
CREATE INDEX "budget_overrides_scope_status_idx" ON "budget_overrides"("organisation_id", "project_id", "database_config_id", "status");

-- CreateIndex
CREATE INDEX "budget_overrides_budget_status_idx" ON "budget_overrides"("budget_id", "status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "cost_centres_organisation_id_code_key" ON "cost_centres"("organisation_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "cost_centre_mappings_organisation_id_kind_value_key" ON "cost_centre_mappings"("organisation_id", "kind", "value");

-- CreateIndex
CREATE INDEX "cost_centre_mappings_cost_centre_id_idx" ON "cost_centre_mappings"("cost_centre_id");

-- CreateIndex
CREATE INDEX "cost_allocation_rules_organisation_id_idx" ON "cost_allocation_rules"("organisation_id");

-- AddForeignKey
ALTER TABLE "budget_overrides" ADD CONSTRAINT "budget_overrides_budget_id_fkey" FOREIGN KEY ("budget_id") REFERENCES "budgets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_centres" ADD CONSTRAINT "cost_centres_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_centre_mappings" ADD CONSTRAINT "cost_centre_mappings_cost_centre_id_fkey" FOREIGN KEY ("cost_centre_id") REFERENCES "cost_centres"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cost_allocation_rules" ADD CONSTRAINT "cost_allocation_rules_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chargeback_settings" ADD CONSTRAINT "chargeback_settings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
