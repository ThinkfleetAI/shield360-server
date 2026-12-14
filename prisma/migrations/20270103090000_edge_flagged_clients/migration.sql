-- SHIELD: clients that touched a decoy, shared by an environment's Edge
-- instances. A new table only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "edge_flagged_clients" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "edge_flagged_clients_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "edge_flagged_clients_database_config_id_address_key" ON "edge_flagged_clients"("database_config_id", "address");
CREATE INDEX IF NOT EXISTS "edge_flagged_clients_database_config_id_expires_at_idx" ON "edge_flagged_clients"("database_config_id", "expires_at");
