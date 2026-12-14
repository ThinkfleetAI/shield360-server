-- SHIELD: activity provenance integrity — tombstones for records a person's
-- erasure removed: the seq, the record's hashes and the erasure's audit event,
-- no content. Verification reads a tombstoned seq as lawfully erased.
CREATE TABLE "provenance_tombstone" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "seq" BIGINT NOT NULL,
    "record_hash" TEXT NOT NULL,
    "prev_chain_hash" TEXT NOT NULL,
    "chain_hash" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "audit_event_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provenance_tombstone_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "provenance_tombstone_database_config_id_seq_key" ON "provenance_tombstone"("database_config_id", "seq");

ALTER TABLE "provenance_tombstone" ADD CONSTRAINT "provenance_tombstone_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append-only, like checkpoints: the same rule, with a message naming the table.
CREATE FUNCTION "provenance_append_only"() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
    END IF;
    IF EXISTS (SELECT 1 FROM "databaseconfig" WHERE "id" = OLD."database_config_id") THEN
        RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
    END IF;
    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "provenance_tombstone_append_only"
    BEFORE UPDATE OR DELETE ON "provenance_tombstone"
    FOR EACH ROW EXECUTE FUNCTION "provenance_append_only"();
