-- SHIELD: compliance per app — an evidence package generated for one app records the app's inventory asset key.
ALTER TABLE "evidence_package" ADD COLUMN IF NOT EXISTS "scope_asset_key" TEXT;
