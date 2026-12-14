-- SHIELD: re-import every spend connector's full history once.
--
-- Vendor costs move to a table keyed by API key as well (ClickHouse migration
-- create-vendor-costs-v2). The first table deduplicated costs split between
-- keys down to one row, so what it holds is short, on Anthropic by about 98%.
-- A sync imports full history when `backfill` is not false and sets it to
-- false when done; setting it back makes the next sync rebuild each
-- connector's history in the new table.
UPDATE "connector_instances"
SET "settings" = (
        CASE WHEN "settings" IS NULL OR btrim("settings") = '' THEN '{}'::jsonb ELSE "settings"::jsonb END
        || '{"backfill": true}'::jsonb
    )::text
WHERE "category" = 'spend'
  AND "type" IN ('openai_costs', 'anthropic_costs', 'azure_openai', 'aws_bedrock', 'aws_costs', 'azure_costs', 'gcp_costs');
