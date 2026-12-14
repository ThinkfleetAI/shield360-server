-- SHIELD: Edge WAF settings managed in the console (lib/platform/edge/waf-settings.ts),
-- delivered to enrolled Edge instances with the platform policy as edgeWaf.
-- Null: no settings; instances run on their own configuration file alone.
ALTER TABLE "edge_settings" ADD COLUMN IF NOT EXISTS "waf" JSONB;
