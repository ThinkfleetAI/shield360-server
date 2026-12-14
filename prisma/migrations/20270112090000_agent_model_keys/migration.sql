-- SHIELD: agent model keys. Keys agents call AI providers with through an
-- Edge AI route; only each key's sha256 is kept. New table; nothing existing
-- changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "agent_model_key" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "vendors" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "models" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "model_map" JSONB NOT NULL DEFAULT '{}',
    "budget_usd" DOUBLE PRECISION,
    "budget_period" TEXT NOT NULL DEFAULT 'day',
    "requests_per_minute" INTEGER,
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" TEXT,
    "revoke_reason" TEXT NOT NULL DEFAULT '',
    "last_used_at" TIMESTAMP(3),
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "agent_model_key_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_model_key_token_hash_key" ON "agent_model_key"("token_hash");
CREATE INDEX IF NOT EXISTS "agent_model_key_database_config_id_idx" ON "agent_model_key"("database_config_id");
CREATE INDEX IF NOT EXISTS "agent_model_key_agent_id_idx" ON "agent_model_key"("agent_id");

DO $$ BEGIN
    ALTER TABLE "agent_model_key" ADD CONSTRAINT "agent_model_key_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_identity"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
