-- SHIELD: persistence — the host agent's persistence watch (cron, systemd units, authorized_keys, ld.so.preload, sudoers…), on by default, detect-only.
ALTER TABLE "host_agent_settings" ADD COLUMN IF NOT EXISTS "persistence_watch" BOOLEAN NOT NULL DEFAULT true;
