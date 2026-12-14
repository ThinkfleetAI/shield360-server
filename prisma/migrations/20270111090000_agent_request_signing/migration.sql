-- SHIELD: agent request signing (Web Bot Auth). Each environment's signer name
-- (the host that serves its key directory) and the public keys its agents
-- sign with. New tables; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "agent_signer" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "agent_signer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_signer_database_config_id_key" ON "agent_signer"("database_config_id");
CREATE UNIQUE INDEX IF NOT EXISTS "agent_signer_name_key" ON "agent_signer"("name");

CREATE TABLE IF NOT EXISTS "agent_signing_key" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "directory_signature" TEXT NOT NULL,
    "signature_created" TIMESTAMP(3) NOT NULL,
    "signature_expires" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_signing_key_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "agent_signing_key_database_config_id_key_id_key" ON "agent_signing_key"("database_config_id", "key_id");
CREATE INDEX IF NOT EXISTS "agent_signing_key_database_config_id_signature_expires_idx" ON "agent_signing_key"("database_config_id", "signature_expires");
