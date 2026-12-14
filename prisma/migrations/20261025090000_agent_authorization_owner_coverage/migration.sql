-- SHIELD: agent identity coverage — additive only.
-- The owner an orphaned-owner alert was raised for: a new owner who later
-- leaves raises it again.
ALTER TABLE "agent_authorization_profile" ADD COLUMN "orphan_alerted_owner_id" TEXT;
-- The Shield360 member accountable for an AI inventory asset (an agent seen in
-- telemetry, a coding agent, Copilot). The free-text owner stays beside it.
ALTER TABLE "ai_inventory_records" ADD COLUMN "owner_user_id" TEXT;
