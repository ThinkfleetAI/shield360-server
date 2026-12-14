-- SHIELD: automatic stop on Blueprint drift. A defaulted column; nothing
-- existing changes. Safe to run twice.

ALTER TABLE "agent_authorization_profile" ADD COLUMN IF NOT EXISTS "auto_stop_on_drift" BOOLEAN NOT NULL DEFAULT false;
