-- SHIELD: product modules — when a plan's Base316 subscription was created.
-- A plain Team key bought before module SKUs went on sale keeps every module;
-- one bought since is the Developer product (plans.ts, legacyModulesCutoff).
-- Existing rows stay null, which counts as bought before: nothing changes on
-- deploy.

-- AlterTable
ALTER TABLE "organisation_plans" ADD COLUMN "base316_subscription_created_at" TIMESTAMP(3);
