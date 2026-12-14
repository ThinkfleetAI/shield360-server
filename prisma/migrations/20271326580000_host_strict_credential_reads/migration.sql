-- SHIELD: credential owners — off by default: a language runtime reading a cloud credential file is reported at low confidence, report-only.
ALTER TABLE "host_agent_settings" ADD COLUMN IF NOT EXISTS "strict_credential_reads" BOOLEAN NOT NULL DEFAULT false;
