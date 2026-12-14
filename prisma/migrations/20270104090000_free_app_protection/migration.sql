-- SHIELD: free app protection — WAF and RASP events stored a month on the
-- free tool, and when storing them stopped. Two nullable or defaulted columns
-- on hosted_usage; nothing existing changes. Safe to run twice.

ALTER TABLE "hosted_usage" ADD COLUMN IF NOT EXISTS "protection_events" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "hosted_usage" ADD COLUMN IF NOT EXISTS "protection_capped_at" TIMESTAMP(3);
