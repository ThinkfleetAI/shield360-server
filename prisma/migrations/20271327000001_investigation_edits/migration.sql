-- SHIELD: investigation template — analysts' edits to the generated investigation of a record.
CREATE TABLE IF NOT EXISTS "investigation_edits" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT,
    "database_config_id" TEXT,
    "source_type" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "edited_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "investigation_edits_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "investigation_edits_record_field_key" ON "investigation_edits"("organisation_id", "source_type", "record_id", "field");
CREATE INDEX IF NOT EXISTS "investigation_edits_record_idx" ON "investigation_edits"("organisation_id", "source_type", "record_id");

DO $$ BEGIN
    ALTER TABLE "investigation_edits" ADD CONSTRAINT "investigation_edits_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- A record's timeline reads its audit entries by target.
CREATE INDEX IF NOT EXISTS "audit_events_org_target_idx" ON "audit_events"("organisation_id", "target_id");
