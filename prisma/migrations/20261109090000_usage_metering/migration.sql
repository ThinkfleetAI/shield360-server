-- SHIELD: usage metering — monthly monitored people and production AI apps per
-- organisation (and per self-hosted install), and the usage terms an issued
-- licence sets (null: no limit).

-- AlterTable
ALTER TABLE "issued_licenses" ADD COLUMN     "apps" INTEGER,
ADD COLUMN     "company_wide" JSONB,
ADD COLUMN     "users" INTEGER;

-- CreateTable
CREATE TABLE "usage_snapshots" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT,
    "month" TEXT NOT NULL,
    "monitored_people" INTEGER NOT NULL DEFAULT 0,
    "people_by_source" JSONB,
    "unattributed_people" INTEGER NOT NULL DEFAULT 0,
    "production_apps" INTEGER NOT NULL DEFAULT 0,
    "app_calls" BIGINT NOT NULL DEFAULT 0,
    "apps" JSONB,
    "alerted_users" INTEGER NOT NULL DEFAULT 0,
    "alerted_apps" INTEGER NOT NULL DEFAULT 0,
    "final" BOOLEAN NOT NULL DEFAULT false,
    "computed_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "usage_snapshots_organisation_id_month_idx" ON "usage_snapshots"("organisation_id", "month");

-- CreateIndex
CREATE INDEX "usage_snapshots_month_idx" ON "usage_snapshots"("month");

-- AddForeignKey
ALTER TABLE "usage_snapshots" ADD CONSTRAINT "usage_snapshots_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

