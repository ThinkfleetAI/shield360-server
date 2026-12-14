-- SHIELD: app limits (SaaS) — production apps admitted against the hosted plan at ingest, and those refused over it, per organisation and month.
-- CreateTable
CREATE TABLE "app_admissions" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "app_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'ingest',
    "admitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_admissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_refusals" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "app_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "refused_spans" BIGINT NOT NULL DEFAULT 0,
    "first_refused_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_refused_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "alerted_at" TIMESTAMP(3),

    CONSTRAINT "app_refusals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "app_admissions_organisation_id_month_app_key_key" ON "app_admissions"("organisation_id", "month", "app_key");

-- CreateIndex
CREATE UNIQUE INDEX "app_refusals_organisation_id_month_app_key_key" ON "app_refusals"("organisation_id", "month", "app_key");

-- AddForeignKey
ALTER TABLE "app_admissions" ADD CONSTRAINT "app_admissions_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_refusals" ADD CONSTRAINT "app_refusals_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

