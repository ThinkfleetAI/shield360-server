-- SHIELD: problems — signals of one fault grouped over the service map, with
-- a deterministic root cause and blast radius (src/lib/problems).
-- CreateTable
CREATE TABLE IF NOT EXISTS "problems" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "open_key" TEXT,
    "title" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "root_node" TEXT NOT NULL,
    "root_label" TEXT NOT NULL,
    "root_cause" JSONB NOT NULL DEFAULT '{}',
    "blast_radius" JSONB NOT NULL DEFAULT '{}',
    "signals" JSONB NOT NULL DEFAULT '[]',
    "signal_count" INTEGER NOT NULL DEFAULT 0,
    "graph" JSONB NOT NULL DEFAULT '{}',
    "incident_id" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL,
    "last_signal_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),
    "acknowledged_at" TIMESTAMP(3),
    "acknowledged_by_user_id" TEXT,
    "acknowledged_by_email" TEXT,
    "summary" TEXT,
    "summary_model" TEXT,
    "summary_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "problems_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "problems_project_id_open_key_key" ON "problems"("project_id", "open_key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "problems_organisation_id_project_id_status_started_at_idx" ON "problems"("organisation_id", "project_id", "status", "started_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "problems_status_last_signal_at_idx" ON "problems"("status", "last_signal_at");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "problems" ADD CONSTRAINT "problems_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "problems" ADD CONSTRAINT "problems_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
