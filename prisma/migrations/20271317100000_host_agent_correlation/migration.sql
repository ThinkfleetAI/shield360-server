-- SHIELD: host agent in the protection triangle — the connections that
-- reached the web process behind a detection, and the client and Edge
-- request Shield360 joined it to. Safe to run twice.
ALTER TABLE "host_detections" ADD COLUMN IF NOT EXISTS "peer_conns" TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE "host_detections" ADD COLUMN IF NOT EXISTS "client" TEXT;
ALTER TABLE "host_detections" ADD COLUMN IF NOT EXISTS "client_via" TEXT;
ALTER TABLE "host_detections" ADD COLUMN IF NOT EXISTS "edge_request_id" TEXT;

-- SHIELD: host agent — each host's outcome for each block it was asked to
-- enforce (block everywhere's host layer): applied, failed, refused or
-- unsupported, with the reason.
CREATE TABLE IF NOT EXISTS "host_block_results" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "host_agent_id" TEXT NOT NULL,
    "block_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "host_block_results_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "host_block_results_block_id_host_agent_id_key" ON "host_block_results"("block_id", "host_agent_id");
CREATE INDEX IF NOT EXISTS "host_block_results_database_config_id_idx" ON "host_block_results"("database_config_id");
