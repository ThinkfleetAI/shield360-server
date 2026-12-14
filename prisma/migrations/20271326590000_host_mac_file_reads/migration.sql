-- SHIELD: macos file reads — auto (default: paused when eslogger goes over its CPU budget), always or off.
ALTER TABLE "host_agent_settings" ADD COLUMN IF NOT EXISTS "mac_file_reads" TEXT NOT NULL DEFAULT 'auto';
