-- SHIELD: four-pillar billing (SaaS) — what was reported to Base316 per
-- organization, day and meter, and the apps protected per month. New tables
-- only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "base316_usage_reports" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "meter" TEXT NOT NULL,
    "value" DECIMAL(24,8) NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "reported_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "base316_usage_reports_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "base316_usage_reports_idempotency_key_key" ON "base316_usage_reports"("idempotency_key");
CREATE UNIQUE INDEX IF NOT EXISTS "base316_usage_reports_organisation_id_day_meter_key" ON "base316_usage_reports"("organisation_id", "day", "meter");
CREATE INDEX IF NOT EXISTS "base316_usage_reports_status_day_idx" ON "base316_usage_reports"("status", "day");

CREATE TABLE IF NOT EXISTS "protected_app_months" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "app_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "protected_app_months_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "protected_app_months_organisation_id_month_app_key_key" ON "protected_app_months"("organisation_id", "month", "app_key");
CREATE INDEX IF NOT EXISTS "protected_app_months_organisation_id_month_idx" ON "protected_app_months"("organisation_id", "month");

DO $$ BEGIN
    ALTER TABLE "base316_usage_reports" ADD CONSTRAINT "base316_usage_reports_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "protected_app_months" ADD CONSTRAINT "protected_app_months_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
