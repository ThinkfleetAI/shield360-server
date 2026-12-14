-- SHIELD: virtual patching — public advisory import for Known CVEs. Global,
-- public data: OSV.dev advisories for the packages tenants report, CISA KEV
-- and FIRST EPSS per CVE, and the import's runs (lib/security/patch-feed/import-run.ts).
CREATE TABLE "known_cve_advisories" (
    "advisory_id" TEXT NOT NULL,
    "ecosystem" TEXT NOT NULL,
    "package" TEXT NOT NULL,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "ranges" JSONB NOT NULL DEFAULT '[]',
    "versions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fixed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "severity" TEXT NOT NULL,
    "cvss" DOUBLE PRECISION,
    "summary" TEXT NOT NULL,
    "references" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source" TEXT NOT NULL,
    "modified" TIMESTAMP(3) NOT NULL,
    "imported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "known_cve_advisories_pkey" PRIMARY KEY ("advisory_id","ecosystem","package")
);

CREATE INDEX "known_cve_advisories_package_idx" ON "known_cve_advisories"("ecosystem", "package");

CREATE TABLE "known_cve_signals" (
    "cve" TEXT NOT NULL,
    "kev" BOOLEAN NOT NULL DEFAULT false,
    "kev_date_added" TIMESTAMP(3),
    "epss" DOUBLE PRECISION,
    "epss_percentile" DOUBLE PRECISION,
    "epss_date" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "known_cve_signals_pkey" PRIMARY KEY ("cve")
);

CREATE TABLE "known_cve_import_runs" (
    "id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "status" TEXT NOT NULL,
    "packages" INTEGER NOT NULL DEFAULT 0,
    "queried" INTEGER NOT NULL DEFAULT 0,
    "advisories" INTEGER NOT NULL DEFAULT 0,
    "signals" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,

    CONSTRAINT "known_cve_import_runs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "known_cve_import_runs_started_at_idx" ON "known_cve_import_runs"("started_at");
