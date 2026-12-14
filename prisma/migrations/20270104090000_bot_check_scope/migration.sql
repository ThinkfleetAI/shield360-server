-- SHIELD: Shield360 Bot Check — a tenant scope on each check, and a per-site
-- high-volume setting for siteverify. Additive only; safe to run twice.

ALTER TABLE "bot_check_sites" ADD COLUMN IF NOT EXISTS "high_volume" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "bot_check_events" ADD COLUMN IF NOT EXISTS "scope" TEXT;

CREATE INDEX IF NOT EXISTS "bot_check_events_site_id_scope_created_at_idx" ON "bot_check_events"("site_id", "scope", "created_at");
