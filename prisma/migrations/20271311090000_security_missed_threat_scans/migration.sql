-- SHIELD: AI Defense — what people miss: each environment's detector scan
-- (lease, outcome, last findings). Safe to run twice.
CREATE TABLE IF NOT EXISTS "security_missed_threat_scans" (
    "database_config_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "last_started_at" TIMESTAMP(3),
    "last_finished_at" TIMESTAMP(3),
    "last_outcome" TEXT,
    "locked_until" TIMESTAMP(3),
    "findings" JSONB NOT NULL DEFAULT '[]',
    "unavailable" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "security_missed_threat_scans_pkey" PRIMARY KEY ("database_config_id")
);

CREATE INDEX IF NOT EXISTS "security_missed_threat_scans_last_started_at_idx" ON "security_missed_threat_scans"("last_started_at");

DO $$ BEGIN
    ALTER TABLE "security_missed_threat_scans" ADD CONSTRAINT "security_missed_threat_scans_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
