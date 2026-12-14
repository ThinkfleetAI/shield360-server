-- SHIELD: alert grouping — how long an open incident keeps gathering alerts
-- after its last one; null keeps today's behavior (until it resolves).
ALTER TABLE "escalation_policies" ADD COLUMN IF NOT EXISTS "group_window_minutes" INTEGER;
