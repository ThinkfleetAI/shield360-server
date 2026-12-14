-- SHIELD: Edge network firewall — what each Edge instance reports about its
-- stateful firewall (null until it reports one), and the security-group
-- style rules the console defines per environment. Safe to run twice.
ALTER TABLE "edge_instance" ADD COLUMN IF NOT EXISTS "network_firewall" JSONB;

CREATE TABLE IF NOT EXISTS "edge_network_firewall_settings" (
    "database_config_id" TEXT NOT NULL,
    "groups" JSONB NOT NULL DEFAULT '[]',
    "rules" JSONB NOT NULL DEFAULT '[]',
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "edge_network_firewall_settings_pkey" PRIMARY KEY ("database_config_id")
);
