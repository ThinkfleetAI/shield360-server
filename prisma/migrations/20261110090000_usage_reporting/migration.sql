-- SHIELD: usage reporting — a self-hosted install's own report key and last
-- report (usage_report_sender), and on the portal the key pinned per
-- registered install and the months each install reported.

-- CreateTable
CREATE TABLE "usage_report_sender" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "public_key" TEXT NOT NULL,
    "private_key" TEXT NOT NULL,
    "key_pinned_at" TIMESTAMP(3),
    "last_attempt_at" TIMESTAMP(3),
    "last_sent_at" TIMESTAMP(3),
    "last_sent_month" TEXT,
    "last_final_month" TEXT,
    "last_error" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_report_sender_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_usage_keys" (
    "id" TEXT NOT NULL,
    "portal_deployment_id" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "pinned_via" TEXT NOT NULL,
    "pinned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_usage_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_usage_reports" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "portal_deployment_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "license_id" TEXT NOT NULL,
    "monitored_people" INTEGER NOT NULL,
    "production_apps" INTEGER NOT NULL,
    "app_calls" BIGINT NOT NULL,
    "product_version" TEXT NOT NULL,
    "computed_at" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_usage_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "portal_usage_keys_portal_deployment_id_key" ON "portal_usage_keys"("portal_deployment_id");

-- CreateIndex
CREATE INDEX "portal_usage_reports_customer_id_month_idx" ON "portal_usage_reports"("customer_id", "month");

-- CreateIndex
CREATE UNIQUE INDEX "portal_usage_reports_portal_deployment_id_month_key" ON "portal_usage_reports"("portal_deployment_id", "month");

-- AddForeignKey
ALTER TABLE "portal_usage_keys" ADD CONSTRAINT "portal_usage_keys_portal_deployment_id_fkey" FOREIGN KEY ("portal_deployment_id") REFERENCES "portal_deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_usage_reports" ADD CONSTRAINT "portal_usage_reports_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "portal_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_usage_reports" ADD CONSTRAINT "portal_usage_reports_portal_deployment_id_fkey" FOREIGN KEY ("portal_deployment_id") REFERENCES "portal_deployments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

