-- SHIELD: CVE function guards — the vulnerable functions an imported OSV
-- advisory names for its package (affected[].ecosystem_specific /
-- database_specific; lib/security/patch-feed/guards.ts). Additive: rows
-- written before it hold none and gain them when OSV modifies the record.
ALTER TABLE "known_cve_advisories" ADD COLUMN IF NOT EXISTS "functions" JSONB NOT NULL DEFAULT '[]';
