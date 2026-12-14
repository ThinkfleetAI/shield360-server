-- SHIELD: activity provenance integrity. Each tenant's provenance records form
-- a hash chain (chain_hash = SHA-256(prev_chain_hash || record_hash), in seq
-- order) whose head lives here, and signed checkpoints over ranges of it.

-- Public halves of rotated attestation keys, so what they signed stays verifiable.
CREATE TABLE "retired_attestation_key" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "public_key_pem" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL,
    "retired_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retired_attestation_key_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "retired_attestation_key_database_config_id_key_id_key" ON "retired_attestation_key"("database_config_id", "key_id");

ALTER TABLE "retired_attestation_key" ADD CONSTRAINT "retired_attestation_key_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The head of each tenant's chain. Appends lock this row.
CREATE TABLE "provenance_chain_head" (
    "database_config_id" TEXT NOT NULL,
    "last_seq" BIGINT NOT NULL DEFAULT 0,
    "last_chain_hash" TEXT NOT NULL,
    "checkpointed_seq" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "provenance_chain_head_pkey" PRIMARY KEY ("database_config_id")
);

ALTER TABLE "provenance_chain_head" ADD CONSTRAINT "provenance_chain_head_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Signed checkpoints over ranges of the chain.
CREATE TABLE "provenance_checkpoint" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "from_seq" BIGINT NOT NULL,
    "to_seq" BIGINT NOT NULL,
    "record_count" INTEGER NOT NULL,
    "prev_chain_hash" TEXT NOT NULL,
    "last_chain_hash" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provenance_checkpoint_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "provenance_checkpoint_database_config_id_to_seq_key" ON "provenance_checkpoint"("database_config_id", "to_seq");

CREATE INDEX "provenance_checkpoint_database_config_id_from_seq_idx" ON "provenance_checkpoint"("database_config_id", "from_seq");

ALTER TABLE "provenance_checkpoint" ADD CONSTRAINT "provenance_checkpoint_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Checkpoints are append-only. An update is always refused; a delete only
-- when its database config is gone (the cascade fires after the parent row
-- is removed, so the parent is no longer visible here).
CREATE FUNCTION "provenance_checkpoint_append_only"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION 'provenance checkpoints are append-only';
    END IF;
    IF EXISTS (SELECT 1 FROM "databaseconfig" WHERE "id" = OLD."database_config_id") THEN
        RAISE EXCEPTION 'provenance checkpoints are append-only';
    END IF;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "provenance_checkpoint_append_only"
    BEFORE UPDATE OR DELETE ON "provenance_checkpoint"
    FOR EACH ROW EXECUTE FUNCTION "provenance_checkpoint_append_only"();
