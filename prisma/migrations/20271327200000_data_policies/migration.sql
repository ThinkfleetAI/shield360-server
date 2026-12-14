-- SHIELD: entity cost guardrails — per-entity sensitive data compliance policies.
-- Each policy binds a default guard action and optional per-kind overrides to
-- a specific app, person, agent or team within an environment.

CREATE TABLE IF NOT EXISTS "data_policies" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_value" TEXT NOT NULL,
    "entity_label" TEXT,
    "default_action" TEXT NOT NULL DEFAULT 'warn',
    "kind_overrides" JSONB NOT NULL DEFAULT '{}',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_policies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "data_policies_entity_unique" ON "data_policies"("organisation_id", "project_id", "database_config_id", "entity_type", "entity_value");
CREATE INDEX IF NOT EXISTS "data_policies_organisation_id_project_id_database_config_id_idx" ON "data_policies"("organisation_id", "project_id", "database_config_id");

ALTER TABLE "data_policies" DROP CONSTRAINT IF EXISTS "data_policies_organisation_id_fkey";
ALTER TABLE "data_policies" ADD CONSTRAINT "data_policies_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "data_policies" DROP CONSTRAINT IF EXISTS "data_policies_project_id_fkey";
ALTER TABLE "data_policies" ADD CONSTRAINT "data_policies_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
