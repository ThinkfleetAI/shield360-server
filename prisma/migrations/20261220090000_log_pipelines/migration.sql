-- SHIELD: log pipelines — per-environment log processors applied at ingest, and their versions.
CREATE TABLE IF NOT EXISTS "log_pipelines" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "processors" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_user_id" TEXT NOT NULL,
    "stats_since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lines_seen" BIGINT NOT NULL DEFAULT 0,
    "lines_dropped" BIGINT NOT NULL DEFAULT 0,
    "lines_failed" BIGINT NOT NULL DEFAULT 0,
    "lines_skipped" BIGINT NOT NULL DEFAULT 0,
    "last_failure_at" TIMESTAMP(3),
    "last_failure" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "log_pipelines_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "log_pipelines_database_config_id_key" ON "log_pipelines"("database_config_id");

DO $$ BEGIN
    ALTER TABLE "log_pipelines" ADD CONSTRAINT "log_pipelines_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "log_pipeline_versions" (
    "id" TEXT NOT NULL,
    "pipeline_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "processors" JSONB NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "log_pipeline_versions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "log_pipeline_versions_pipeline_id_version_key" ON "log_pipeline_versions"("pipeline_id", "version");

DO $$ BEGIN
    ALTER TABLE "log_pipeline_versions" ADD CONSTRAINT "log_pipeline_versions_pipeline_id_fkey" FOREIGN KEY ("pipeline_id") REFERENCES "log_pipelines"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
