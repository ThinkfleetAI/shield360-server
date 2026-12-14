-- A subscription a spend connector mirrors from the vendor's seat list, so the
-- estimate and the bill count the same seats. Null for one entered by hand.
ALTER TABLE "subscription" ADD COLUMN "managed_by" TEXT;

CREATE INDEX "subscription_managed_by_idx" ON "subscription"("managed_by");
