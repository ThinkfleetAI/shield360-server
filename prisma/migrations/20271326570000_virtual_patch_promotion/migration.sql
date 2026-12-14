-- SHIELD: virtual patching — automatic promotion monitor -> block, opt-in per
-- environment (lib/security/patch-feed/promote.ts): off | kev.
ALTER TABLE "rasp_environment_defaults" ADD COLUMN "auto_promote" TEXT NOT NULL DEFAULT 'off';

-- When each protection last changed mode (existing rows: their last update,
-- the conservative choice), when promotion raised it, and the last step back.
ALTER TABLE "virtual_patch_protections" ADD COLUMN "mode_since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
UPDATE "virtual_patch_protections" SET "mode_since" = "updated_at";
ALTER TABLE "virtual_patch_protections" ADD COLUMN "promoted_at" TIMESTAMP(3);
ALTER TABLE "virtual_patch_protections" ADD COLUMN "demoted_at" TIMESTAMP(3);
ALTER TABLE "virtual_patch_protections" ADD COLUMN "demoted_reason" TEXT;
