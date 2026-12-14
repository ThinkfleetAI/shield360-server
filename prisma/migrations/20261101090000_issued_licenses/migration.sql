-- CreateTable
CREATE TABLE "issued_licenses" (
    "id" TEXT NOT NULL,
    "license_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "customer_name" TEXT NOT NULL,
    "customer_id" TEXT,
    "seats" INTEGER NOT NULL,
    "modules" JSONB,
    "features" TEXT[],
    "not_before" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "grace_days" INTEGER NOT NULL,
    "deployment_id" TEXT,
    "kid" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "note" TEXT,
    "issued_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" TEXT,
    "revoke_reason" TEXT,

    CONSTRAINT "issued_licenses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "issued_licenses_license_id_key" ON "issued_licenses"("license_id");

-- CreateIndex
CREATE INDEX "issued_licenses_customer_id_idx" ON "issued_licenses"("customer_id");

-- CreateIndex
CREATE INDEX "issued_licenses_created_at_idx" ON "issued_licenses"("created_at");

