-- SHIELD: error tracking — issues grouped from exceptions and error logs per data source (normalised message only), and the scanner's progress per data source.
-- CreateTable
CREATE TABLE "error_issues" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'span',
    "service" TEXT NOT NULL DEFAULT '',
    "exception_type" TEXT NOT NULL DEFAULT '',
    "message" TEXT NOT NULL DEFAULT '',
    "culprit" TEXT NOT NULL DEFAULT '',
    "frames" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'open',
    "count" BIGINT NOT NULL DEFAULT 0,
    "first_seen" TIMESTAMP(3) NOT NULL,
    "last_seen" TIMESTAMP(3) NOT NULL,
    "releases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "last_trace_id" TEXT,
    "last_span_id" TEXT,
    "resolved_at" TIMESTAMP(3),
    "resolved_by_email" TEXT,
    "ignored_at" TIMESTAMP(3),
    "regressed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "error_issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "error_issue_scans" (
    "database_config_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "scanned_until" TIMESTAMP(3) NOT NULL,
    "locked_until" TIMESTAMP(3),
    "last_error" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "error_issue_scans_pkey" PRIMARY KEY ("database_config_id")
);

-- CreateIndex
CREATE INDEX "error_issues_organisation_id_project_id_last_seen_idx" ON "error_issues"("organisation_id", "project_id", "last_seen");

-- CreateIndex
CREATE INDEX "error_issues_database_config_id_status_last_seen_idx" ON "error_issues"("database_config_id", "status", "last_seen");

-- CreateIndex
CREATE UNIQUE INDEX "error_issues_database_config_id_fingerprint_key" ON "error_issues"("database_config_id", "fingerprint");

-- CreateIndex
CREATE INDEX "error_issue_scans_scanned_until_idx" ON "error_issue_scans"("scanned_until");

-- AddForeignKey
ALTER TABLE "error_issues" ADD CONSTRAINT "error_issues_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "error_issues" ADD CONSTRAINT "error_issues_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "error_issue_scans" ADD CONSTRAINT "error_issue_scans_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

