-- SHIELD: protection triangle — a flagged client an app verdict blocked:
-- every Edge instance blocks it, not only marks it. Safe to run twice.
ALTER TABLE "edge_flagged_clients" ADD COLUMN IF NOT EXISTS "block" BOOLEAN NOT NULL DEFAULT false;

-- SHIELD: protection triangle — the environment's context/verdict key (encrypted).
CREATE TABLE IF NOT EXISTS "edge_context_key" (
    "database_config_id" TEXT NOT NULL,
    "kid" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "previous_kid" TEXT,
    "previous_secret" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "rotated_at" TIMESTAMP(3),
    CONSTRAINT "edge_context_key_pkey" PRIMARY KEY ("database_config_id")
);
