-- SHIELD: trial licences — a base licence marked as a trial in its payload,
-- and a portal entitlement whose self-service licences are trials.

-- AlterTable
ALTER TABLE "issued_licenses" ADD COLUMN     "trial" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "portal_entitlements" ADD COLUMN     "trial" BOOLEAN NOT NULL DEFAULT false;
