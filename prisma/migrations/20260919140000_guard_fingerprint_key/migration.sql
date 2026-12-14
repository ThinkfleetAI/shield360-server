-- The organisation's key for fingerprinting what guards find, encrypted.
-- Made on first use.
ALTER TABLE "collector_policy" ADD COLUMN "guard_fingerprint_key" TEXT;
