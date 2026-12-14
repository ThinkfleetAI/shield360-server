-- SHIELD: service level objectives — an app's promise over a rolling window per
-- environment, and its good/total counts per hour. Counts only.
-- CreateTable
CREATE TABLE "service_level_objectives" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "service" TEXT NOT NULL,
    "indicator" TEXT NOT NULL,
    "latency_threshold_ms" INTEGER,
    "uptime_monitor_id" TEXT,
    "target" DOUBLE PRECISION NOT NULL,
    "window_days" INTEGER NOT NULL DEFAULT 28,
    "filled_from" TIMESTAMP(3),
    "filled_through" TIMESTAMP(3),
    "snapshot" JSONB,
    "refreshed_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_level_objectives_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slo_hours" (
    "slo_id" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "good" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "total" DOUBLE PRECISION NOT NULL DEFAULT 0,

    CONSTRAINT "slo_hours_pkey" PRIMARY KEY ("slo_id","hour")
);

-- CreateIndex
CREATE INDEX "service_level_objectives_scope_idx" ON "service_level_objectives"("organisation_id", "project_id", "database_config_id");

-- AddForeignKey
ALTER TABLE "service_level_objectives" ADD CONSTRAINT "service_level_objectives_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_level_objectives" ADD CONSTRAINT "service_level_objectives_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slo_hours" ADD CONSTRAINT "slo_hours_slo_id_fkey" FOREIGN KEY ("slo_id") REFERENCES "service_level_objectives"("id") ON DELETE CASCADE ON UPDATE CASCADE;
