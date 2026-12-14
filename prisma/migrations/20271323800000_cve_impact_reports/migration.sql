-- SHIELD: CVE impact reports and the report center (lib/reports). A known CVE
-- matched to a package an environment runs, who is told about it per
-- organization, and the reports generated on demand or with a notification.
CREATE TABLE "cve_impact_events" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "advisory" TEXT NOT NULL,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "title" TEXT NOT NULL,
    "ecosystem" TEXT NOT NULL,
    "package" TEXT NOT NULL,
    "versions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "severity" TEXT NOT NULL,
    "cvss" DOUBLE PRECISION,
    "kev" BOOLEAN NOT NULL DEFAULT false,
    "kev_date_added" TIMESTAMP(3),
    "epss_percentile" DOUBLE PRECISION,
    "fixed_version" TEXT,
    "first_detected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_matched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "notified_at" TIMESTAMP(3),
    "escalated_at" TIMESTAMP(3),
    "escalation_reasons" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "escalation_notified_at" TIMESTAMP(3),
    "report_id" TEXT,
    "managed_finding_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cve_impact_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cve_impact_events_scope_key" ON "cve_impact_events"("database_config_id", "advisory", "ecosystem", "package");
CREATE INDEX "cve_impact_events_organisation_id_first_detected_at_idx" ON "cve_impact_events"("organisation_id", "first_detected_at");
ALTER TABLE "cve_impact_events" ADD CONSTRAINT "cve_impact_events_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "cve_impact_report_settings" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "include_medium" BOOLEAN NOT NULL DEFAULT false,
    "recipients" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cve_impact_report_settings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "cve_impact_report_settings_organisation_id_key" ON "cve_impact_report_settings"("organisation_id");
ALTER TABLE "cve_impact_report_settings" ADD CONSTRAINT "cve_impact_report_settings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "generated_reports" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "scope" JSONB NOT NULL DEFAULT '{}',
    "title" TEXT NOT NULL,
    "model" JSONB NOT NULL,
    "named" BOOLEAN NOT NULL DEFAULT false,
    "trigger" TEXT NOT NULL DEFAULT 'on_demand',
    "generated_by_user_id" TEXT,
    "on_behalf_of" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "generated_reports_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "generated_reports_database_config_id_created_at_idx" ON "generated_reports"("database_config_id", "created_at");
CREATE INDEX "generated_reports_organisation_id_created_at_idx" ON "generated_reports"("organisation_id", "created_at");
ALTER TABLE "generated_reports" ADD CONSTRAINT "generated_reports_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: the report center — who may generate reports on demand: the stored
-- system roles get the grants the catalog ships (src/lib/rbac/catalog.ts).
-- Owners hold "*"; a provider's grants come from the catalog, not a row.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'report_center.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'security')
  AND NOT ('report_center.read' = ANY("permissions"));
