-- SHIELD: Investigate an issue — questions investigated across the project's
-- data, with follow-up turns. Safe to run twice.

CREATE TABLE IF NOT EXISTS "issue_investigations" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "workspace" TEXT,
    "scope" JSONB NOT NULL DEFAULT '{}',
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cache" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "issue_investigations_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "issue_investigations_organisation_id_project_id_created_at_idx" ON "issue_investigations"("organisation_id", "project_id", "created_at");
CREATE INDEX IF NOT EXISTS "issue_investigations_database_config_id_idx" ON "issue_investigations"("database_config_id");
DO $$ BEGIN
    ALTER TABLE "issue_investigations" ADD CONSTRAINT "issue_investigations_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "issue_investigations" ADD CONSTRAINT "issue_investigations_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "issue_investigation_turns" (
    "id" TEXT NOT NULL,
    "investigation_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "progress" JSONB NOT NULL DEFAULT '[]',
    "answer" TEXT,
    "confidence" TEXT,
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "sources" JSONB NOT NULL DEFAULT '[]',
    "run_id" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    CONSTRAINT "issue_investigation_turns_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "issue_investigation_turns_status_created_at_idx" ON "issue_investigation_turns"("status", "created_at");
CREATE INDEX IF NOT EXISTS "issue_investigation_turns_investigation_id_created_at_idx" ON "issue_investigation_turns"("investigation_id", "created_at");
DO $$ BEGIN
    ALTER TABLE "issue_investigation_turns" ADD CONSTRAINT "issue_investigation_turns_investigation_id_fkey" FOREIGN KEY ("investigation_id") REFERENCES "issue_investigations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
