-- SHIELD: AI attack story — the path an attack on a security case took. A new
-- table only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "analyst_attack_stories" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "trigger" TEXT NOT NULL DEFAULT 'manual',
    "window_hours" INTEGER NOT NULL DEFAULT 2,
    "requested_by_user_id" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMP(3),
    "story" JSONB,
    "target_sealed" TEXT,
    "run_id" TEXT,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "analyst_attack_stories_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "analyst_attack_stories_case_id_key" ON "analyst_attack_stories"("case_id");
CREATE INDEX IF NOT EXISTS "analyst_attack_stories_status_queued_at_idx" ON "analyst_attack_stories"("status", "queued_at");
CREATE INDEX IF NOT EXISTS "analyst_attack_stories_organisation_id_queued_at_idx" ON "analyst_attack_stories"("organisation_id", "queued_at");
CREATE INDEX IF NOT EXISTS "analyst_attack_stories_database_config_id_idx" ON "analyst_attack_stories"("database_config_id");

DO $$ BEGIN
    ALTER TABLE "analyst_attack_stories" ADD CONSTRAINT "analyst_attack_stories_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "security_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
