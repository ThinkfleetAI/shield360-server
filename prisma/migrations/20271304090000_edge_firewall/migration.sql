-- SHIELD: Edge firewall — what each Edge instance reports about its TCP and
-- UDP listeners (null until it reports a firewall), and the listeners the
-- console defines per environment. Safe to run twice.
ALTER TABLE "edge_instance" ADD COLUMN IF NOT EXISTS "firewall" JSONB;

CREATE TABLE IF NOT EXISTS "edge_firewall_settings" (
    "database_config_id" TEXT NOT NULL,
    "listeners" JSONB NOT NULL DEFAULT '[]',
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "edge_firewall_settings_pkey" PRIMARY KEY ("database_config_id")
);
