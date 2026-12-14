-- SHIELD: agent Blueprints. Each agent's approved design, by version; drift is
-- measured against the approved one. New table; nothing existing changes.
-- Safe to run twice.

CREATE TABLE IF NOT EXISTS "agent_blueprint" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "spec" JSONB NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "note" TEXT NOT NULL DEFAULT '',
    "created_by_user_id" TEXT NOT NULL,
    "approved_by_user_id" TEXT,
    "approved_at" TIMESTAMP(3),
    "drift_alerted_for" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_blueprint_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_blueprint_agent_id_version_key" ON "agent_blueprint"("agent_id", "version");
CREATE INDEX IF NOT EXISTS "agent_blueprint_database_config_id_idx" ON "agent_blueprint"("database_config_id");
CREATE INDEX IF NOT EXISTS "agent_blueprint_agent_id_status_idx" ON "agent_blueprint"("agent_id", "status");

DO $$ BEGIN
    ALTER TABLE "agent_blueprint" ADD CONSTRAINT "agent_blueprint_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_identity"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
