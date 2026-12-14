-- SHIELD: honeypot controls — the full Honeypots panel's settings and the
-- last test run asked for. Safe to run twice.
ALTER TABLE "edge_honeypot_settings" ADD COLUMN IF NOT EXISTS "controls" JSONB;
ALTER TABLE "edge_honeypot_settings" ADD COLUMN IF NOT EXISTS "simulate_id" TEXT;
ALTER TABLE "edge_honeypot_settings" ADD COLUMN IF NOT EXISTS "simulate_level" INTEGER;
ALTER TABLE "edge_honeypot_settings" ADD COLUMN IF NOT EXISTS "simulate_at" TIMESTAMP(3);
