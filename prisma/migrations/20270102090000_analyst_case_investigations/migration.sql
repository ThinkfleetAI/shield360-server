-- SHIELD: the AI investigator on security cases. A new table only; nothing
-- existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "analyst_case_investigations" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "trigger" TEXT NOT NULL DEFAULT 'auto',
    "question" TEXT NOT NULL DEFAULT '',
    "requested_by_user_id" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMP(3),
    "finding_id" TEXT,
    "suggestions" JSONB NOT NULL DEFAULT '[]',
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "analyst_case_investigations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "analyst_case_investigations_case_id_key" ON "analyst_case_investigations"("case_id");
CREATE INDEX IF NOT EXISTS "analyst_case_investigations_status_queued_at_idx" ON "analyst_case_investigations"("status", "queued_at");
CREATE INDEX IF NOT EXISTS "analyst_case_investigations_organisation_id_queued_at_idx" ON "analyst_case_investigations"("organisation_id", "queued_at");
CREATE INDEX IF NOT EXISTS "analyst_case_investigations_database_config_id_idx" ON "analyst_case_investigations"("database_config_id");

DO $$ BEGIN
    ALTER TABLE "analyst_case_investigations" ADD CONSTRAINT "analyst_case_investigations_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "analyst_case_investigations" ADD CONSTRAINT "analyst_case_investigations_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "analyst_case_investigations" ADD CONSTRAINT "analyst_case_investigations_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "security_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
