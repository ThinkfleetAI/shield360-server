-- SHIELD: agent tests red teaming. A run records the strategies it ran with and
-- its results counted by category and strategy; a result records the strategy
-- that made it. Additive only: both columns are nullable and existing rows
-- read as plain runs.
ALTER TABLE "agent_test_run" ADD COLUMN "red_team" JSONB;
ALTER TABLE "agent_test_result" ADD COLUMN "strategy" TEXT;
