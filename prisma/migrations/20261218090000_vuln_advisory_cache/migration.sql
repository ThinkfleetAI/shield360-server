-- SHIELD: code security — the tenant-independent cache of OSV.dev answers.
CREATE TABLE IF NOT EXISTS "vuln_advisories" (
    "id" TEXT NOT NULL,
    "modified" TIMESTAMP(3) NOT NULL,
    "published" TIMESTAMP(3),
    "withdrawn" TIMESTAMP(3),
    "summary" TEXT NOT NULL,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "severity" TEXT NOT NULL,
    "cvss" DOUBLE PRECISION,
    "cwe" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source" TEXT NOT NULL,
    "affected" JSONB NOT NULL DEFAULT '[]',
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vuln_advisories_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "vuln_advisories_fetched_at_idx" ON "vuln_advisories"("fetched_at");

CREATE TABLE IF NOT EXISTS "vuln_package_queries" (
    "ecosystem" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "advisory_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "checked_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vuln_package_queries_pkey" PRIMARY KEY ("ecosystem","name","version")
);

CREATE INDEX IF NOT EXISTS "vuln_package_queries_name_checked_at_idx" ON "vuln_package_queries"("name", "checked_at");
CREATE INDEX IF NOT EXISTS "vuln_package_queries_checked_at_idx" ON "vuln_package_queries"("checked_at");
