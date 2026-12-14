-- SHIELD: per account reading, the rate-limit tier (Claude Max 5x or 20x) and
-- the health of the Claude plan-usage cache on that machine, so a machine
-- whose cache turns unrecognised (Anthropic changed the format) is noticed.
ALTER TABLE "ai_account_identity" ADD COLUMN "rate_limit_tier" TEXT NOT NULL DEFAULT '';
ALTER TABLE "ai_account_identity" ADD COLUMN "plan_usage_status" TEXT NOT NULL DEFAULT '';
