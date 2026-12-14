-- SHIELD: code security — scans uploaded by `shield360 scan`, their findings
-- and components, and the status a team sets on each finding.
-- CreateTable
CREATE TABLE IF NOT EXISTS "code_scans" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_name" TEXT NOT NULL,
    "commit" TEXT,
    "branch" TEXT,
    "scanner" TEXT NOT NULL,
    "scanner_version" TEXT NOT NULL,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "critical" INTEGER NOT NULL DEFAULT 0,
    "high" INTEGER NOT NULL DEFAULT 0,
    "medium" INTEGER NOT NULL DEFAULT 0,
    "low" INTEGER NOT NULL DEFAULT 0,
    "unknown" INTEGER NOT NULL DEFAULT 0,
    "misconfigurations" INTEGER NOT NULL DEFAULT 0,
    "secrets" INTEGER NOT NULL DEFAULT 0,
    "components" INTEGER NOT NULL DEFAULT 0,
    "ai_components" INTEGER NOT NULL DEFAULT 0,
    "uploaded_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "code_scans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "code_scan_findings" (
    "id" TEXT NOT NULL,
    "scan_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "package_name" TEXT,
    "package_version" TEXT,
    "fixed_version" TEXT,
    "ecosystem" TEXT,
    "purl" TEXT,
    "severity" TEXT NOT NULL,
    "cvss" DOUBLE PRECISION,
    "title" TEXT NOT NULL,
    "cwe" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "published_at" TIMESTAMP(3),
    "file" TEXT NOT NULL,
    "line" INTEGER,
    "resolution" TEXT,
    "ai_component" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "code_scan_findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "code_scan_components" (
    "id" TEXT NOT NULL,
    "scan_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "ecosystem" TEXT NOT NULL,
    "purl" TEXT,
    "direct" BOOLEAN NOT NULL DEFAULT false,
    "file" TEXT,
    "ai_component" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "code_scan_components_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "code_finding_status" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "note" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "code_finding_status_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "code_scans_database_config_id_app_target_type_target_name_c_idx" ON "code_scans"("database_config_id", "app", "target_type", "target_name", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "code_scans_database_config_id_created_at_idx" ON "code_scans"("database_config_id", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "code_scan_findings_scan_id_idx" ON "code_scan_findings"("scan_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "code_scan_findings_database_config_id_fingerprint_idx" ON "code_scan_findings"("database_config_id", "fingerprint");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "code_scan_findings_database_config_id_app_kind_severity_idx" ON "code_scan_findings"("database_config_id", "app", "kind", "severity");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "code_scan_components_scan_id_idx" ON "code_scan_components"("scan_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "code_scan_components_database_config_id_app_name_idx" ON "code_scan_components"("database_config_id", "app", "name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "code_scan_components_database_config_id_ai_component_idx" ON "code_scan_components"("database_config_id", "ai_component");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "code_finding_status_database_config_id_fingerprint_key" ON "code_finding_status"("database_config_id", "fingerprint");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "code_scans" ADD CONSTRAINT "code_scans_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "code_scan_findings" ADD CONSTRAINT "code_scan_findings_scan_id_fkey" FOREIGN KEY ("scan_id") REFERENCES "code_scans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "code_scan_findings" ADD CONSTRAINT "code_scan_findings_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "code_scan_components" ADD CONSTRAINT "code_scan_components_scan_id_fkey" FOREIGN KEY ("scan_id") REFERENCES "code_scans"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "code_scan_components" ADD CONSTRAINT "code_scan_components_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "code_finding_status" ADD CONSTRAINT "code_finding_status_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

