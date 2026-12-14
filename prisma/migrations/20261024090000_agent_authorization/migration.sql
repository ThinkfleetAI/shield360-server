-- SHIELD: agent authorization. Additive only: three columns with defaults on
-- agent_grant, four new tables, and new permissions appended to the shipped
-- roles. No existing row is rewritten: existing grants read as allowing every
-- action (the column default), so an agent behaves exactly as before until an
-- administrator narrows its grants or enrols it with an owner and a purpose.

-- AlterTable
ALTER TABLE "agent_grant" ADD COLUMN     "actions" TEXT[] DEFAULT ARRAY['read', 'write', 'delete']::TEXT[],
ADD COLUMN     "elevation_id" TEXT,
ADD COLUMN     "purpose" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "agent_authorization_profile" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "owner_user_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "risk_tier" TEXT NOT NULL DEFAULT 'medium',
    "models" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "destinations" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "daily_spend_usd" DOUBLE PRECISION,
    "monthly_spend_usd" DOUBLE PRECISION,
    "environments" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "require_known_delegator" BOOLEAN NOT NULL DEFAULT false,
    "elevation_allowed" BOOLEAN NOT NULL DEFAULT true,
    "review_interval_days" INTEGER NOT NULL DEFAULT 90,
    "last_reviewed_at" TIMESTAMP(3),
    "review_overdue_alerted_for" TIMESTAMP(3),
    "killed_at" TIMESTAMP(3),
    "killed_by_user_id" TEXT,
    "kill_reason" TEXT NOT NULL DEFAULT '',
    "created_by_user_id" TEXT NOT NULL,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_authorization_profile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_authorization_decision" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "agent_name" TEXT NOT NULL DEFAULT '',
    "point" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "target" TEXT NOT NULL DEFAULT '',
    "action" TEXT NOT NULL DEFAULT '',
    "outcome" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "policy_version" TEXT NOT NULL,
    "on_behalf_of_user_id" TEXT,
    "on_behalf_of_ref" TEXT,
    "environment" TEXT NOT NULL DEFAULT '',
    "cost_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "elevation_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_authorization_decision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_elevation_request" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "requester_user_id" TEXT NOT NULL,
    "requested_via" TEXT NOT NULL DEFAULT 'agent',
    "on_behalf_of_user_id" TEXT,
    "dimension" TEXT NOT NULL,
    "resource_id" TEXT,
    "tool" TEXT,
    "action" TEXT NOT NULL DEFAULT '',
    "target" TEXT NOT NULL,
    "justification" TEXT NOT NULL DEFAULT '',
    "requested_hours" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'submitted',
    "risk_rating" TEXT,
    "reviewer_user_id" TEXT,
    "rejection_reason" TEXT NOT NULL DEFAULT '',
    "decided_at" TIMESTAMP(3),
    "grant_expires_at" TIMESTAMP(3),
    "grant_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_elevation_request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_access_review" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "reviewer_user_id" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "findings" JSONB NOT NULL DEFAULT '[]',
    "removed_grants" INTEGER NOT NULL DEFAULT 0,
    "notes" TEXT NOT NULL DEFAULT '',
    "policy_version" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_access_review_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_authorization_profile_agent_id_key" ON "agent_authorization_profile"("agent_id");

-- CreateIndex
CREATE INDEX "agent_authorization_profile_database_config_id_idx" ON "agent_authorization_profile"("database_config_id");

-- CreateIndex
CREATE INDEX "agent_authorization_decision_database_config_id_agent_id_cr_idx" ON "agent_authorization_decision"("database_config_id", "agent_id", "created_at");

-- CreateIndex
CREATE INDEX "agent_authorization_decision_database_config_id_created_at_idx" ON "agent_authorization_decision"("database_config_id", "created_at");

-- CreateIndex
CREATE INDEX "agent_elevation_request_database_config_id_status_idx" ON "agent_elevation_request"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "agent_elevation_request_agent_id_status_idx" ON "agent_elevation_request"("agent_id", "status");

-- CreateIndex
CREATE INDEX "agent_access_review_database_config_id_created_at_idx" ON "agent_access_review"("database_config_id", "created_at");

-- CreateIndex
CREATE INDEX "agent_access_review_agent_id_created_at_idx" ON "agent_access_review"("agent_id", "created_at");

-- AddForeignKey
ALTER TABLE "agent_authorization_profile" ADD CONSTRAINT "agent_authorization_profile_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_identity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_elevation_request" ADD CONSTRAINT "agent_elevation_request_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_identity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_access_review" ADD CONSTRAINT "agent_access_review_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_identity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: who may see every agent's permissions, decisions, elevations and
-- reviews. Auditors read them as evidence (the controls and the evidence package).
UPDATE "roles"
SET "permissions" = array_append("permissions", 'agent_authorization.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst')
  AND NOT ('agent_authorization.read' = ANY("permissions"));

-- SHIELD: who may change an agent's permissions and pull its kill switch.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'agent_authorization.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin')
  AND NOT ('agent_authorization.manage' = ANY("permissions"));

-- SHIELD: who may attest an access review (an agent's owner may always attest their own).
UPDATE "roles"
SET "permissions" = array_append("permissions", 'agent_authorization.review'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('agent_authorization.review' = ANY("permissions"));

-- SHIELD: who may approve an agent's elevation request (never one they asked for or benefit from).
UPDATE "roles"
SET "permissions" = array_append("permissions", 'agent_authorization.approve'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('agent_authorization.approve' = ANY("permissions"));

-- SHIELD: on-behalf-of access — what an agent may do for a person is at most
-- what these say the person may have an agent do.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'agent_delegation.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('agent_delegation.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'agent_delegation.write'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'analyst', 'member')
  AND NOT ('agent_delegation.write' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'agent_delegation.delete'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin')
  AND NOT ('agent_delegation.delete' = ANY("permissions"));
