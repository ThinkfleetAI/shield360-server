-- SHIELD: decoy upload folders — a fake upload folder with canary files in each web root (host agent, with honeypots on).
ALTER TABLE "host_agent_settings" ADD COLUMN IF NOT EXISTS "decoy_uploads" BOOLEAN NOT NULL DEFAULT false;
