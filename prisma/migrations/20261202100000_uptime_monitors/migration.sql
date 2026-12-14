-- SHIELD: uptime monitoring — HTTP(S) monitors per project, their check results (kept 14 days) and daily totals (for uptime over months).
-- CreateTable
CREATE TABLE "uptime_monitors" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "service" TEXT NOT NULL DEFAULT '',
    "url" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'GET',
    "expected_status" TEXT NOT NULL DEFAULT '200-299',
    "keyword" TEXT,
    "interval_minutes" INTEGER NOT NULL DEFAULT 5,
    "timeout_seconds" INTEGER NOT NULL DEFAULT 10,
    "fail_after" INTEGER NOT NULL DEFAULT 2,
    "severity" TEXT NOT NULL DEFAULT 'critical',
    "check_tls" BOOLEAN NOT NULL DEFAULT true,
    "tls_warn_days" INTEGER NOT NULL DEFAULT 14,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'unknown',
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "down_since" TIMESTAMP(3),
    "last_checked_at" TIMESTAMP(3),
    "next_check_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMP(3),
    "last_status_code" INTEGER,
    "last_response_ms" INTEGER,
    "last_error" TEXT,
    "tls_expires_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "uptime_monitors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "uptime_checks" (
    "id" TEXT NOT NULL,
    "monitor_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "checked_at" TIMESTAMP(3) NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "status_code" INTEGER,
    "response_ms" INTEGER,
    "error" TEXT,
    "region" TEXT NOT NULL DEFAULT 'shield360',

    CONSTRAINT "uptime_checks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "uptime_days" (
    "monitor_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "checks" INTEGER NOT NULL DEFAULT 0,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "total_ms" BIGINT NOT NULL DEFAULT 0,
    "max_ms" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "uptime_days_pkey" PRIMARY KEY ("monitor_id","day")
);

-- CreateIndex
CREATE INDEX "uptime_monitors_organisation_id_project_id_idx" ON "uptime_monitors"("organisation_id", "project_id");

-- CreateIndex
CREATE INDEX "uptime_monitors_enabled_next_check_at_idx" ON "uptime_monitors"("enabled", "next_check_at");

-- CreateIndex
CREATE INDEX "uptime_checks_monitor_id_checked_at_idx" ON "uptime_checks"("monitor_id", "checked_at");

-- CreateIndex
CREATE INDEX "uptime_checks_checked_at_idx" ON "uptime_checks"("checked_at");

-- CreateIndex
CREATE INDEX "uptime_days_day_idx" ON "uptime_days"("day");

-- AddForeignKey
ALTER TABLE "uptime_monitors" ADD CONSTRAINT "uptime_monitors_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uptime_monitors" ADD CONSTRAINT "uptime_monitors_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uptime_checks" ADD CONSTRAINT "uptime_checks_monitor_id_fkey" FOREIGN KEY ("monitor_id") REFERENCES "uptime_monitors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "uptime_days" ADD CONSTRAINT "uptime_days_monitor_id_fkey" FOREIGN KEY ("monitor_id") REFERENCES "uptime_monitors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

