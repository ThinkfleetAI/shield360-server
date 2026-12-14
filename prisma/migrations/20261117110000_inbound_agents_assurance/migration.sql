-- SHIELD: inbound agents — passport assurance, mandates and agent facts.
-- Additive: every new column has a default or is nullable.

ALTER TABLE "inbound_agent_policy" ADD COLUMN "min_assurance" TEXT NOT NULL DEFAULT 'none';

ALTER TABLE "inbound_agent_decision"
    ADD COLUMN "assurance" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "mandate_id" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "mandate_expires_at" TIMESTAMP(3),
    ADD COLUMN "agent_status" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "agent_environment" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "agent_risk" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "agent_owner_domain" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "agent_reviewed_at" TIMESTAMP(3),
    ADD COLUMN "agent_enrolled_at" TIMESTAMP(3);
