-- SIEM and security-tool export: where an organisation (or one of its
-- projects) sends its security events, with per-stream delivery cursors and
-- health. Secrets are stored encrypted by the application.

-- CreateTable
CREATE TABLE "siem_destinations" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "credentials" TEXT,
    "categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "start_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cursors" JSONB NOT NULL DEFAULT '{}',
    "locked_until" TIMESTAMP(3),
    "next_attempt_at" TIMESTAMP(3),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "last_attempt_at" TIMESTAMP(3),
    "last_success_at" TIMESTAMP(3),
    "last_error" TEXT,
    "last_error_at" TIMESTAMP(3),
    "lag_seconds" INTEGER,
    "sent_by_hour" JSONB NOT NULL DEFAULT '{}',
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "siem_destinations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "siem_destinations_organisation_id_idx" ON "siem_destinations"("organisation_id");

-- CreateIndex
CREATE INDEX "siem_destinations_project_id_idx" ON "siem_destinations"("project_id");

-- CreateIndex
CREATE INDEX "siem_destinations_paused_next_attempt_at_idx" ON "siem_destinations"("paused", "next_attempt_at");

-- AddForeignKey
ALTER TABLE "siem_destinations" ADD CONSTRAINT "siem_destinations_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "siem_destinations" ADD CONSTRAINT "siem_destinations_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

