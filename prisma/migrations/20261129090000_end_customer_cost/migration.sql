-- SHIELD: cost per end customer — identity settings, synced billing customers, revenue for margin, and the usage push log.
CREATE TABLE "end_customer_settings" (
    "organisation_id" TEXT NOT NULL,
    "hash_tenant_ids" BOOLEAN NOT NULL DEFAULT false,
    "cost_share_threshold" DOUBLE PRECISION NOT NULL DEFAULT 0.3,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "end_customer_settings_pkey" PRIMARY KEY ("organisation_id")
);

CREATE TABLE "end_customer" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "external_ref" TEXT NOT NULL,
    "name" TEXT,
    "plan" TEXT,
    "mrr" DOUBLE PRECISION,
    "currency" TEXT,
    "mapped_tenant_id" TEXT,
    "aliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "synced_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "end_customer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "end_customer_connector_id_database_config_id_external_ref_key" ON "end_customer"("connector_id", "database_config_id", "external_ref");
CREATE INDEX "end_customer_database_config_id_idx" ON "end_customer"("database_config_id");

CREATE TABLE "end_customer_revenue" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "source" TEXT NOT NULL,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "end_customer_revenue_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "end_customer_revenue_database_config_id_customer_id_month_key" ON "end_customer_revenue"("database_config_id", "customer_id", "month");
CREATE INDEX "end_customer_revenue_database_config_id_month_idx" ON "end_customer_revenue"("database_config_id", "month");

CREATE TABLE "end_customer_usage_push" (
    "id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "external_ref" TEXT,
    "period_start" TIMESTAMP(3) NOT NULL,
    "period_end" TIMESTAMP(3) NOT NULL,
    "unit" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "event_id" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "end_customer_usage_push_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "end_customer_usage_push_connector_id_database_config_id_cus_key" ON "end_customer_usage_push"("connector_id", "database_config_id", "customer_id", "period_start");
CREATE INDEX "end_customer_usage_push_connector_id_created_at_idx" ON "end_customer_usage_push"("connector_id", "created_at");
