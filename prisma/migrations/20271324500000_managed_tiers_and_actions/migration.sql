-- SHIELD: managed services — tiers (Watch / Guard / Guard+), response targets,
-- customer-approved actions and pre-approved playbooks (src/lib/managed).
-- New columns default to what existing rows meant (every grant so far is a
-- Watch grant: read and report only); new tables. Safe to run twice.

ALTER TABLE "provider_grants" ADD COLUMN IF NOT EXISTS "tier" TEXT NOT NULL DEFAULT 'watch';
ALTER TABLE "provider_grants" ADD COLUMN IF NOT EXISTS "response_targets" JSONB;

ALTER TABLE "managed_findings" ADD COLUMN IF NOT EXISTS "target_minutes" INTEGER;
ALTER TABLE "managed_findings" ADD COLUMN IF NOT EXISTS "target_business_hours" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "managed_findings" ADD COLUMN IF NOT EXISTS "due_at" TIMESTAMP(3);
ALTER TABLE "managed_findings" ADD COLUMN IF NOT EXISTS "first_response_at" TIMESTAMP(3);
ALTER TABLE "managed_findings" ADD COLUMN IF NOT EXISTS "response_note" TEXT;
ALTER TABLE "managed_findings" ADD COLUMN IF NOT EXISTS "resolved_at" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "managed_findings_organisation_id_due_at_idx" ON "managed_findings"("organisation_id", "due_at");

CREATE TABLE IF NOT EXISTS "managed_playbooks" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "max_duration_minutes" INTEGER,
    "routes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "apps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "layer" TEXT,
    "approved_by_user_id" TEXT NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" TEXT,
    "last_triggered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "managed_playbooks_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "managed_playbooks_organisation_id_database_config_id_idx" ON "managed_playbooks"("organisation_id", "database_config_id");

CREATE TABLE IF NOT EXISTS "managed_action_requests" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "provider_grant_id" TEXT,
    "provider_key" TEXT NOT NULL,
    "finding_id" TEXT,
    "source" TEXT NOT NULL DEFAULT 'request',
    "playbook_id" TEXT,
    "kind" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "reason" TEXT NOT NULL,
    "impact" TEXT,
    "duration_minutes" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requested_by_user_id" TEXT,
    "requested_by_name" TEXT NOT NULL,
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_note" TEXT,
    "executed_at" TIMESTAMP(3),
    "executed_as_user_id" TEXT,
    "result" JSONB,
    "undo" JSONB,
    "failure_reason" TEXT,
    "revert_at" TIMESTAMP(3),
    "undone_at" TIMESTAMP(3),
    "undone_by_user_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "managed_action_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "managed_action_requests_organisation_id_status_created_at_idx" ON "managed_action_requests"("organisation_id", "status", "created_at");
CREATE INDEX IF NOT EXISTS "managed_action_requests_status_expires_at_idx" ON "managed_action_requests"("status", "expires_at");
CREATE INDEX IF NOT EXISTS "managed_action_requests_status_revert_at_idx" ON "managed_action_requests"("status", "revert_at");

DO $$ BEGIN
    ALTER TABLE "managed_playbooks" ADD CONSTRAINT "managed_playbooks_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "managed_action_requests" ADD CONSTRAINT "managed_action_requests_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "managed_action_requests" ADD CONSTRAINT "managed_action_requests_playbook_id_fkey" FOREIGN KEY ("playbook_id") REFERENCES "managed_playbooks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- The stored system roles get what the code ships (src/lib/rbac/catalog.ts):
-- reading action requests and playbooks wherever provider findings are read,
-- and approving them (which runs the action) for Administrators and Security.
-- The provider role's grants are fixed in code; owners hold "*".
UPDATE "roles"
SET "permissions" = array_append("permissions", 'managed_actions.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'security', 'member', 'viewer')
  AND NOT ('managed_actions.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'managed_actions.approve'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'security')
  AND NOT ('managed_actions.approve' = ANY("permissions"));
