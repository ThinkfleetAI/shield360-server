-- SHIELD: delegation through hand-offs. The agents that handed the work on,
-- recorded with each decision. A defaulted column; nothing existing changes.
-- Safe to run twice.

ALTER TABLE "agent_authorization_decision" ADD COLUMN IF NOT EXISTS "delegation_chain" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
