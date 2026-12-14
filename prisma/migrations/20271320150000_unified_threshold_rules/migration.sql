-- SHIELD: one rules engine — response rules become threshold rules of the
-- environment's rule set. The rows are copied by the application
-- (lib/security/rules/threshold.ts importResponseRules), which stamps each
-- one moved here; the table stays, read-only, until a later cleanup.
-- has_threshold marks rule set versions with an enabled threshold rule, so
-- the threshold evaluator finds its environments without reading every set.
-- Safe to run twice.
ALTER TABLE "response_rules" ADD COLUMN IF NOT EXISTS "imported_at" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "response_rules_imported_at_idx" ON "response_rules"("imported_at");
ALTER TABLE "security_rule_set_versions" ADD COLUMN IF NOT EXISTS "has_threshold" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "security_rule_set_versions_has_threshold_idx" ON "security_rule_set_versions"("has_threshold");
