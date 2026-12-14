-- SHIELD: incident memory — how resolved incidents were fixed, for later
-- alert investigations to cite. Outlives the incident (no foreign key to it).
-- CreateTable
CREATE TABLE IF NOT EXISTS "incident_resolutions" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "incident_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "service" TEXT NOT NULL DEFAULT '',
    "kinds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signals" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "signatures" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "severity" TEXT NOT NULL,
    "fix_kind" TEXT NOT NULL,
    "note" TEXT,
    "triggered_at" TIMESTAMP(3) NOT NULL,
    "resolved_at" TIMESTAMP(3) NOT NULL,
    "duration_minutes" INTEGER NOT NULL DEFAULT 0,
    "resolved_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "incident_resolutions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "incident_resolutions_incident_id_key" ON "incident_resolutions"("incident_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "incident_resolutions_organisation_id_project_id_resolved_at_idx" ON "incident_resolutions"("organisation_id", "project_id", "resolved_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "incident_resolutions_resolved_at_idx" ON "incident_resolutions"("resolved_at");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "incident_resolutions" ADD CONSTRAINT "incident_resolutions_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "incident_resolutions" ADD CONSTRAINT "incident_resolutions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
