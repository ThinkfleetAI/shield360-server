-- SHIELD: L4 sign-in — the console's CA rotation request and revoked certificate serials for Edge.
ALTER TABLE "edge_firewall_settings" ADD COLUMN IF NOT EXISTS "sign_in_ca_rotate" TEXT;
ALTER TABLE "edge_firewall_settings" ADD COLUMN IF NOT EXISTS "sign_in_revoked" JSONB NOT NULL DEFAULT '[]';
