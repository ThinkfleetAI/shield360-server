-- The telemetry tables a ClickHouse connector reads, when they are not the
-- OTel exporter's defaults. Null means the default.
ALTER TABLE "databaseconfig" ADD COLUMN "traces_table" TEXT;
ALTER TABLE "databaseconfig" ADD COLUMN "logs_table" TEXT;
ALTER TABLE "databaseconfig" ADD COLUMN "metrics_table" TEXT;
