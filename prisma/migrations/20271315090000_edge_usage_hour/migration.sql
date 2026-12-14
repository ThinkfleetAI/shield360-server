-- SHIELD: marketplace metering — Edge instance-hours and bytes proxied by
-- marketplace installs, reported to Base316 hourly. Safe to run twice.
CREATE TABLE IF NOT EXISTS "edge_usage_hour" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "instance_id" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "cloud" TEXT NOT NULL,
    "bytes" BIGINT NOT NULL DEFAULT 0,
    "reported_at" TIMESTAMP(3),
    CONSTRAINT "edge_usage_hour_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "edge_usage_hour_instance_id_hour_key" ON "edge_usage_hour"("instance_id", "hour");
CREATE INDEX IF NOT EXISTS "edge_usage_hour_reported_at_hour_idx" ON "edge_usage_hour"("reported_at", "hour");
CREATE INDEX IF NOT EXISTS "edge_usage_hour_database_config_id_idx" ON "edge_usage_hour"("database_config_id");
