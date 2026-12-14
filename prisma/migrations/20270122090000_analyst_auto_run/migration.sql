-- SHIELD: AI analyst on demand — the analyst runs a model only when a person
-- asks, unless an organization turns automatic runs on. Off for everyone,
-- existing organizations included: automatic investigations spent tokens on
-- every alert and case.
ALTER TABLE "analyst_settings" ADD COLUMN IF NOT EXISTS "auto_run" BOOLEAN NOT NULL DEFAULT false;
