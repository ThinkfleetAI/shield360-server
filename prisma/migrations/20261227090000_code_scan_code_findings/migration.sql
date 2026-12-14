-- SHIELD: code security — the count of Shield360 code-rule findings per scan.
ALTER TABLE "code_scans" ADD COLUMN "code_findings" INTEGER NOT NULL DEFAULT 0;
