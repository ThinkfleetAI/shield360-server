-- SHIELD: RASP allow-list targets (sdk/rasp/README.md "Allow-list targets"):
-- whether an app's events of the allow-list rules carry their masked
-- destination. Off by default (data minimization).
ALTER TABLE "rasp_setting" ADD COLUMN IF NOT EXISTS "report_targets" BOOLEAN NOT NULL DEFAULT false;
