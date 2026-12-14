-- SHIELD: virtual patching — verification runs (red team cve_validation) and their verdicts per protection.
ALTER TABLE "red_team_runs" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'attack';
ALTER TABLE "red_team_runs" ADD COLUMN IF NOT EXISTS "validation" JSONB NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS "virtual_patch_verifications" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "advisory" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "layer" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "rule_hash" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "checked_at" TIMESTAMP(3) NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "virtual_patch_verifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "virtual_patch_verifications_scope_key" ON "virtual_patch_verifications"("database_config_id", "advisory", "asset", "layer");
CREATE INDEX IF NOT EXISTS "virtual_patch_verifications_org_idx" ON "virtual_patch_verifications"("organisation_id");
