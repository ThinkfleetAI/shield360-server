-- SHIELD: activity provenance integrity — one claim per chained record id, so
-- a span delivered to two replicas at the same instant is chained once. The
-- reservation inserts claims with ON CONFLICT DO NOTHING under the head's
-- lock; the checkpoint job prunes claims older than the dedupe window.
CREATE TABLE "provenance_record_claim" (
    "database_config_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "claimed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provenance_record_claim_pkey" PRIMARY KEY ("database_config_id","record_id")
);

CREATE INDEX "provenance_record_claim_claimed_at_idx" ON "provenance_record_claim"("claimed_at");

ALTER TABLE "provenance_record_claim" ADD CONSTRAINT "provenance_record_claim_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
