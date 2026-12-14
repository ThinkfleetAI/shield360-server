-- Vendor spend limits: the caps administrators set in vendors' own consoles
-- (a Claude Enterprise member's monthly limit, a Cursor member's hard limit, a
-- LiteLLM key's max budget), mirrored by the spend connectors, and every change
-- a sync noticed (e.g. $500 -> $750). Read and managed under the budgets
-- permissions, so no role changes.

-- CreateTable
CREATE TABLE "vendor_spend_limits" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "scope_type" TEXT NOT NULL,
    "scope_id" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "subject_name" TEXT,
    "amount" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "period" TEXT NOT NULL,
    "origin" TEXT NOT NULL DEFAULT '',
    "origin_detail" TEXT,
    "spent" DOUBLE PRECISION,
    "spent_at" TIMESTAMP(3),
    "resets_at" TIMESTAMP(3),
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "synced_at" TIMESTAMP(3) NOT NULL,
    "removed_at" TIMESTAMP(3),
    "alert_state" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "vendor_spend_limits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vendor_spend_limit_changes" (
    "id" TEXT NOT NULL,
    "limit_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount_before" DOUBLE PRECISION,
    "amount_after" DOUBLE PRECISION,
    "origin_before" TEXT,
    "origin_after" TEXT,
    "previous_sync_at" TIMESTAMP(3),
    "detected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vendor_spend_limit_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vendor_spend_limits_scope_idx" ON "vendor_spend_limits"("organisation_id", "project_id", "database_config_id");

-- CreateIndex
CREATE UNIQUE INDEX "vendor_spend_limits_key" ON "vendor_spend_limits"("database_config_id", "connector_id", "scope_type", "scope_id", "period");

-- CreateIndex
CREATE INDEX "vendor_spend_limit_changes_scope_idx" ON "vendor_spend_limit_changes"("organisation_id", "project_id", "database_config_id", "detected_at");

-- CreateIndex
CREATE INDEX "vendor_spend_limit_changes_limit_idx" ON "vendor_spend_limit_changes"("limit_id", "detected_at");

-- AddForeignKey
ALTER TABLE "vendor_spend_limits" ADD CONSTRAINT "vendor_spend_limits_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_spend_limits" ADD CONSTRAINT "vendor_spend_limits_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vendor_spend_limit_changes" ADD CONSTRAINT "vendor_spend_limit_changes_limit_id_fkey" FOREIGN KEY ("limit_id") REFERENCES "vendor_spend_limits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

