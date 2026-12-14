-- SHIELD: per-tenant switch for the scheduled refresh of default model
-- prices. NULL means the edition's default (on in the cloud, off installed).

-- AlterTable
ALTER TABLE "PricingConfigs" ADD COLUMN "catalog_refresh" BOOLEAN;
