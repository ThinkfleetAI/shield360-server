-- SHIELD: telemetry queries run in the background. A search or export too
-- large to answer while a person waits is recorded here, run by the scheduled
-- worker, and its result kept in the export store until it expires.

-- CreateTable
CREATE TABLE "telemetry_query_jobs" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT,
    "database_config_id" TEXT NOT NULL,
    "requested_by_user_id" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "rows_read" BIGINT NOT NULL DEFAULT 0,
    "total_rows" BIGINT NOT NULL DEFAULT 0,
    "result_rows" INTEGER NOT NULL DEFAULT 0,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "storage_key" TEXT,
    "size_bytes" BIGINT,
    "error" TEXT,
    "locked_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),

    CONSTRAINT "telemetry_query_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "telemetry_query_jobs_org_user_created_idx" ON "telemetry_query_jobs"("organisation_id", "requested_by_user_id", "created_at");

-- CreateIndex
CREATE INDEX "telemetry_query_jobs_status_idx" ON "telemetry_query_jobs"("status");

-- AddForeignKey
ALTER TABLE "telemetry_query_jobs" ADD CONSTRAINT "telemetry_query_jobs_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: the background ClickHouse login of a platform-provisioned tenant
-- (the span rollup backfill and background queries), with its own profile
-- and quota on the server.

-- CreateTable
CREATE TABLE "database_config_background_credential" (
    "database_config_id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password_encrypted" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "database_config_background_credential_pkey" PRIMARY KEY ("database_config_id")
);

-- AddForeignKey
ALTER TABLE "database_config_background_credential" ADD CONSTRAINT "database_config_background_credential_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
