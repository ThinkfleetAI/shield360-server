-- SHIELD: four-pillar billing — what a paid plan's abuse ceiling dropped,
-- counted apart from the Free plan's and the environment's own caps. After
-- 20271301090000_ingest_caps, which creates the table. Safe to run twice.
ALTER TABLE "ingest_usage_days" ADD COLUMN IF NOT EXISTS "capped_ceiling" BIGINT NOT NULL DEFAULT 0;
