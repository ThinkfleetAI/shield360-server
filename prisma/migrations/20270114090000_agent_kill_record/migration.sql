-- SHIELD: the kill switch's signed record and automatic stop rules. A new
-- table and three nullable or defaulted profile columns; nothing existing
-- changes. Safe to run twice.

ALTER TABLE "agent_authorization_profile" ADD COLUMN IF NOT EXISTS "auto_stop_spend_usd" DOUBLE PRECISION;
ALTER TABLE "agent_authorization_profile" ADD COLUMN IF NOT EXISTS "auto_stop_spend_minutes" INTEGER NOT NULL DEFAULT 60;
ALTER TABLE "agent_authorization_profile" ADD COLUMN IF NOT EXISTS "auto_stop_refusals" INTEGER;

CREATE TABLE IF NOT EXISTS "agent_kill_record" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "agent_name" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "trigger" TEXT NOT NULL DEFAULT 'manual',
    "reason" TEXT NOT NULL DEFAULT '',
    "actor_user_id" TEXT,
    "revoked" JSONB NOT NULL DEFAULT '{}',
    "seq" INTEGER NOT NULL,
    "prev_hash" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "jws" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_kill_record_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_kill_record_database_config_id_seq_key" ON "agent_kill_record"("database_config_id", "seq");
CREATE INDEX IF NOT EXISTS "agent_kill_record_database_config_id_agent_id_idx" ON "agent_kill_record"("database_config_id", "agent_id");
