-- SHIELD: alert silences, borrowed from Checkmk's downtimes, acknowledgements
-- and notification rules. Maintenance windows (one-off or weekly, in a time
-- zone) hold back notifications of the alerts they cover; an alert can be
-- snoozed, and its acknowledgement can lapse or be cleared when its severity
-- rises. Rules gain hysteresis (fire after N breaching readings, resolve after
-- M clear ones), flap detection and an escalation step.

-- AlterTable
ALTER TABLE "alert_rules" ADD COLUMN     "breach_streak" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "clear_streak" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "escalate_after_minutes" INTEGER,
ADD COLUMN     "escalation_channel_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "escalation_repeat_minutes" INTEGER,
ADD COLUMN     "fire_after" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "flap_threshold" INTEGER,
ADD COLUMN     "flap_window_minutes" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "flapping" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "flapping_since" TIMESTAMP(3),
ADD COLUMN     "resolve_after" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "transitions" TIMESTAMP(3)[] DEFAULT ARRAY[]::TIMESTAMP(3)[];

-- AlterTable
ALTER TABLE "alert_events" ADD COLUMN     "acknowledged_sticky" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "acknowledged_until" TIMESTAMP(3),
ADD COLUMN     "escalated_at" TIMESTAMP(3),
ADD COLUMN     "flapping" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "last_escalated_at" TIMESTAMP(3),
ADD COLUMN     "maintenance_window_id" TEXT,
ADD COLUMN     "snoozed_by_email" TEXT,
ADD COLUMN     "snoozed_by_user_id" TEXT,
ADD COLUMN     "snoozed_until" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "alert_maintenance_windows" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "schedule" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "weekdays" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "start_time" TEXT,
    "end_time" TEXT,
    "time_zone" TEXT NOT NULL DEFAULT 'UTC',
    "scope" TEXT NOT NULL DEFAULT 'project',
    "rule_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "kinds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "notify_critical" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" TEXT,
    "created_by_email" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "alert_maintenance_windows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "alert_maintenance_windows_organisation_id_project_id_idx" ON "alert_maintenance_windows"("organisation_id", "project_id");

-- AddForeignKey
ALTER TABLE "alert_maintenance_windows" ADD CONSTRAINT "alert_maintenance_windows_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_maintenance_windows" ADD CONSTRAINT "alert_maintenance_windows_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

