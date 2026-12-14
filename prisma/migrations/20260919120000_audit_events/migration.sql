-- Who did what in Shield360, and who looked at what. No foreign keys: a record
-- must outlive whatever it describes.
CREATE TABLE "audit_events" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT,
    "database_config_id" TEXT,
    "category" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "actor_type" TEXT NOT NULL,
    "actor_id" TEXT,
    "actor_email" TEXT,
    "target_type" TEXT,
    "target_id" TEXT,
    "method" TEXT,
    "path" TEXT,
    "status" INTEGER,
    "ip" TEXT,
    "user_agent" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "audit_events_organisation_id_created_at_idx" ON "audit_events"("organisation_id", "created_at");
CREATE INDEX "audit_events_organisation_id_category_created_at_idx" ON "audit_events"("organisation_id", "category", "created_at");
CREATE INDEX "audit_events_actor_id_created_at_idx" ON "audit_events"("actor_id", "created_at");

-- Append-only. The application never changes or removes a record, and this
-- makes sure a bug, a script or a stray query cannot either. Retention, when
-- it is added, must set shield360.audit_purge for its own transaction.
CREATE FUNCTION audit_events_append_only() RETURNS trigger AS $$
BEGIN
    IF current_setting('shield360.audit_purge', true) = 'on' AND TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'audit_events is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_events_append_only
    BEFORE UPDATE OR DELETE ON "audit_events"
    FOR EACH ROW EXECUTE FUNCTION audit_events_append_only();
