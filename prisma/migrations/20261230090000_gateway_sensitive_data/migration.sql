-- SHIELD: gateway data protection — whether the gateway applies the
-- organisation's sensitive-data policy to tool arguments and results.
-- Off for every existing environment, so nothing they rely on changes until
-- an administrator turns it on. Safe to run twice.

ALTER TABLE "gateway_protect_settings" ADD COLUMN IF NOT EXISTS "sensitive_data" TEXT NOT NULL DEFAULT 'off';
