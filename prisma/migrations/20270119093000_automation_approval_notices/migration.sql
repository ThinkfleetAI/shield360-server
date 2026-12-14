-- SHIELD: automation workflows — approval notices and maintenance windows.
-- When the people who may approve a waiting step were told and reminded (each
-- claimed once per approval), and the maintenance window a run's trigger fell
-- in. Three nullable columns; nothing existing changes. Safe to run twice.
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "approval_notice_at" TIMESTAMP(3);
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "approval_reminder_at" TIMESTAMP(3);
ALTER TABLE "automation_runs" ADD COLUMN IF NOT EXISTS "maintenance_window_id" TEXT;
