-- SHIELD: RASP triggers for response rules — what a rule's trigger counts:
-- RASP attack types for rasp_attacks, Edge WAF categories for waf_matches.
-- Empty (the default, and every existing rule): everything, as before. The
-- trigger is plain text, so rasp_attacks needs no change of its own. Safe to
-- run twice.
ALTER TABLE "response_rules" ADD COLUMN IF NOT EXISTS "filter" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
