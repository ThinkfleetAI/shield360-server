-- SHIELD: Shield360 Bot Check — siteverify calls counted a month against the
-- plan's allowance, and when each alert went out. Defaulted or nullable
-- columns on hosted_usage; nothing existing changes. Safe to run twice.

ALTER TABLE "hosted_usage" ADD COLUMN IF NOT EXISTS "bot_check_verifications" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "hosted_usage" ADD COLUMN IF NOT EXISTS "bot_check_warned_at" TIMESTAMP(3);
ALTER TABLE "hosted_usage" ADD COLUMN IF NOT EXISTS "bot_check_reached_at" TIMESTAMP(3);
ALTER TABLE "hosted_usage" ADD COLUMN IF NOT EXISTS "bot_check_ceiling_at" TIMESTAMP(3);
