-- SHIELD: code security — when each finding was first seen. Findings are kept
-- for a target's latest scan only, so the first scan that reported one is
-- carried forward on its row (lib/security/code/scans.ts).
ALTER TABLE "code_scan_findings" ADD COLUMN IF NOT EXISTS "first_seen_at" TIMESTAMP(3);
