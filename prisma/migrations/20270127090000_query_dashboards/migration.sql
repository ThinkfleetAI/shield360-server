-- SHIELD: query dashboards — dashboards of query-engine panels, per workspace
-- and environment. A new table only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "query_dashboards" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "workspace" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "definition" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "starter" TEXT,
    "created_by_user_id" TEXT NOT NULL,
    "updated_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "query_dashboards_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "query_dashboards_database_config_id_workspace_idx" ON "query_dashboards"("database_config_id", "workspace");
CREATE INDEX IF NOT EXISTS "query_dashboards_organisation_id_idx" ON "query_dashboards"("organisation_id");

DO $$ BEGIN
    ALTER TABLE "query_dashboards" ADD CONSTRAINT "query_dashboards_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
