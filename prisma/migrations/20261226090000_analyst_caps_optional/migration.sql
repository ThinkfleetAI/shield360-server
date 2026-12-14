-- SHIELD: the AI analyst's organization caps become optional (null: no cap).
-- What limits the analyst is where its model comes from: on hosted
-- Shield360's own model, the plan's monthly allowance; on the organization's
-- own provider key, or self-hosted, that key's provider.
--
-- A row whose three caps still equal the old defaults (1,000,000 tokens,
-- $10 a day, 20 runs an hour) was never tuned, so it loses its caps. A row
-- with any cap changed keeps all three as they are.
--
-- Safe to run twice: dropping a constraint or default that is already gone is
-- a no-op, and the update matches nothing the second time.

ALTER TABLE "analyst_settings" ALTER COLUMN "daily_token_budget" DROP NOT NULL;
ALTER TABLE "analyst_settings" ALTER COLUMN "daily_token_budget" DROP DEFAULT;
ALTER TABLE "analyst_settings" ALTER COLUMN "daily_cost_budget_usd" DROP NOT NULL;
ALTER TABLE "analyst_settings" ALTER COLUMN "daily_cost_budget_usd" DROP DEFAULT;
ALTER TABLE "analyst_settings" ALTER COLUMN "hourly_run_cap" DROP NOT NULL;
ALTER TABLE "analyst_settings" ALTER COLUMN "hourly_run_cap" DROP DEFAULT;

UPDATE "analyst_settings"
SET "daily_token_budget" = NULL, "daily_cost_budget_usd" = NULL, "hourly_run_cap" = NULL
WHERE "daily_token_budget" = 1000000 AND "daily_cost_budget_usd" = 10 AND "hourly_run_cap" = 20;
