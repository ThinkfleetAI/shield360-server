-- Legal holds: data about named people and computers kept until released.
CREATE TABLE "legal_holds" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reference" TEXT,
    "description" TEXT,
    "custodians" JSONB NOT NULL DEFAULT '[]',
    "data_from" TIMESTAMP(3),
    "data_to" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_by_user_id" TEXT NOT NULL,
    "created_by_email" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "released_by_user_id" TEXT,
    "released_by_email" TEXT,
    "released_at" TIMESTAMP(3),
    "release_reason" TEXT,
    "last_preserved_at" TIMESTAMP(3),
    "preserved_counts" JSONB NOT NULL DEFAULT '{}',
    "last_error" TEXT,

    CONSTRAINT "legal_holds_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "legal_holds_database_config_id_status_idx" ON "legal_holds"("database_config_id", "status");
CREATE INDEX "legal_holds_organisation_id_idx" ON "legal_holds"("organisation_id");

-- A hold is evidence of its own: it is released, never deleted.
CREATE FUNCTION legal_holds_no_delete() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'legal holds are released, not deleted';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER legal_holds_no_delete
    BEFORE DELETE ON "legal_holds"
    FOR EACH ROW EXECUTE FUNCTION legal_holds_no_delete();
