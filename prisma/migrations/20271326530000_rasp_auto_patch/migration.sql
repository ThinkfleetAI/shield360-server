-- SHIELD: virtual patching — automatic protection of exposed CVEs, per
-- environment (lib/security/patch-feed/auto-protect.ts): off | monitor.
ALTER TABLE "rasp_environment_defaults" ADD COLUMN "auto_patch" TEXT NOT NULL DEFAULT 'monitor';
