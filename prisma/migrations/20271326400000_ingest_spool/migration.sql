-- SHIELD: durable ingest — telemetry batches kept until ClickHouse takes them.
CREATE TABLE "ingest_spool" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "table_name" TEXT NOT NULL,
    "dedup_token" TEXT NOT NULL,
    "rows" BYTEA NOT NULL,
    "row_count" INTEGER NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ingest_spool_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ingest_spool_next_idx" ON "ingest_spool"("next_attempt_at");
CREATE INDEX "ingest_spool_db_idx" ON "ingest_spool"("database_config_id");
