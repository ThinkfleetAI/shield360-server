-- SHIELD: AI Defense — what people miss: each environment's detector
-- thresholds (only what it changed; the rest are defaults). Safe to run twice.
ALTER TABLE "security_missed_threat_scans" ADD COLUMN IF NOT EXISTS "thresholds" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "security_missed_threat_scans" ADD COLUMN IF NOT EXISTS "thresholds_updated_by_user_id" TEXT;
ALTER TABLE "security_missed_threat_scans" ADD COLUMN IF NOT EXISTS "thresholds_updated_at" TIMESTAMP(3);
