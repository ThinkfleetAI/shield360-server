-- Organisation offboarding: closing an organisation, deleting its data 30 days
-- later, exporting it at any time, and a tombstone recording that it was deleted.

-- AlterTable
ALTER TABLE "organisations" ADD COLUMN     "deletion_blocked_reason" TEXT,
ADD COLUMN     "deletion_checked_at" TIMESTAMP(3),
ADD COLUMN     "deletion_scheduled_for" TIMESTAMP(3),
ADD COLUMN     "terminated_at" TIMESTAMP(3),
ADD COLUMN     "terminated_by_user_id" TEXT,
ADD COLUMN     "termination_reason" TEXT;

-- CreateTable
CREATE TABLE "data_exports" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'organisation',
    "subject" TEXT,
    "requested_by_user_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "stage" TEXT,
    "storage_key" TEXT,
    "size_bytes" BIGINT,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "error" TEXT,
    "locked_until" TIMESTAMP(3),
    "download_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),

    CONSTRAINT "data_exports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organisation_tombstones" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "terminated_at" TIMESTAMP(3),
    "reason" TEXT,
    "deleted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "counts" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "organisation_tombstones_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "data_exports_organisation_id_created_at_idx" ON "data_exports"("organisation_id", "created_at");

-- CreateIndex
CREATE INDEX "data_exports_status_idx" ON "data_exports"("status");

-- CreateIndex
CREATE UNIQUE INDEX "organisation_tombstones_organisation_id_key" ON "organisation_tombstones"("organisation_id");

-- CreateIndex
CREATE INDEX "organisations_deletion_scheduled_for_idx" ON "organisations"("deletion_scheduled_for");

-- AddForeignKey
ALTER TABLE "data_exports" ADD CONSTRAINT "data_exports_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A tombstone is the evidence that deletion happened; like the audit log and
-- legal holds, the database refuses to change or remove one.
CREATE FUNCTION organisation_tombstones_append_only() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'organisation_tombstones is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER organisation_tombstones_append_only
    BEFORE UPDATE OR DELETE ON "organisation_tombstones"
    FOR EACH ROW EXECUTE FUNCTION organisation_tombstones_append_only();
