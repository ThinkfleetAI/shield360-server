-- SHIELD: runtime protection: an app's own sink rules (sdk/rasp/README.md "Sink rules").
ALTER TABLE "rasp_setting" ADD COLUMN IF NOT EXISTS "sinks" JSONB NOT NULL DEFAULT '[]';
