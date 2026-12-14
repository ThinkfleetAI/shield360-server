-- SHIELD: host agent decoys on the shared crumb spec — the crumb a host
-- detection involved (kind, state, owner fingerprint, foreign, epoch,
-- level; never the token). Safe to run twice.
ALTER TABLE "host_detections" ADD COLUMN IF NOT EXISTS "crumb" JSONB;
