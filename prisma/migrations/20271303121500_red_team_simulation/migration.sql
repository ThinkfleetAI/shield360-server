-- SHIELD: red team — simulated attacks the organization runs against its own,
-- verified hosts. Safe to run twice.
CREATE TABLE IF NOT EXISTS "red_team_settings" (
    "organisation_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "killed_at" TIMESTAMP(3),
    "killed_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "red_team_settings_pkey" PRIMARY KEY ("organisation_id")
);

CREATE TABLE IF NOT EXISTS "red_team_targets" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "verified_method" TEXT,
    "verified_at" TIMESTAMP(3),
    "last_checked_at" TIMESTAMP(3),
    "last_check_result" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "red_team_targets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "red_team_targets_database_config_id_host_key" ON "red_team_targets"("database_config_id", "host");

CREATE TABLE IF NOT EXISTS "red_team_runs" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "mode" TEXT NOT NULL DEFAULT 'standard',
    "scope" JSONB NOT NULL,
    "scenario_ids" JSONB NOT NULL DEFAULT '[]',
    "steps" JSONB NOT NULL DEFAULT '[]',
    "reports" JSONB NOT NULL DEFAULT '[]',
    "results" JSONB NOT NULL DEFAULT '[]',
    "summary" JSONB NOT NULL DEFAULT '{}',
    "score" INTEGER,
    "run_key" TEXT NOT NULL,
    "adaptive_calls" INTEGER NOT NULL DEFAULT 0,
    "created_by_user_id" TEXT,
    "claimed_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "stopped_by_user_id" TEXT,
    "stop_reason" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "red_team_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "red_team_runs_database_config_id_created_at_idx" ON "red_team_runs"("database_config_id", "created_at");
CREATE INDEX IF NOT EXISTS "red_team_runs_organisation_id_status_idx" ON "red_team_runs"("organisation_id", "status");
DO $$ BEGIN
    ALTER TABLE "red_team_runs" ADD CONSTRAINT "red_team_runs_target_id_fkey" FOREIGN KEY ("target_id") REFERENCES "red_team_targets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
