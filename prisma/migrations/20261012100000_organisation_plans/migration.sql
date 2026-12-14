-- SHIELD: plans for the hosted SaaS (Personal, Team, Enterprise).
--
-- organisation_plans: one row per organisation, the local copy of its Base316
-- subscription (plan, status, seats, period end) so plan and limit checks read
-- PostgreSQL rather than calling Base316 on every request. Written only by the
-- cloud edition; self-hosted deployments leave it empty.
--
-- billing_webhook_events: the ids of Base316 deliveries already handled, so a
-- retried delivery is acknowledged without being applied twice. Ids, type and
-- outcome only; no payload is kept.
--
-- retired_tenant_databases: a tenant ClickHouse database left on the free
-- server when its project moved to the paid one, until the plans job drops it.

-- CreateTable
CREATE TABLE "organisation_plans" (
    "organisation_id" TEXT NOT NULL,
    "plan" TEXT NOT NULL DEFAULT 'personal',
    "status" TEXT NOT NULL DEFAULT 'active',
    "seats" INTEGER,
    "current_period_end" TIMESTAMP(3),
    "trial_ends_at" TIMESTAMP(3),
    "cancel_at_period_end" BOOLEAN NOT NULL DEFAULT false,
    "base316_subscription_id" TEXT,
    "base316_plan_version_id" TEXT,
    "base316_plan_key" TEXT,
    "base316_customer_id" TEXT,
    "base316_organization_id" TEXT,
    "limit_overrides" JSONB,
    "last_event_at" TIMESTAMP(3),
    "last_activity_at" TIMESTAMP(3),
    "idle_warned_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organisation_plans_pkey" PRIMARY KEY ("organisation_id")
);

-- CreateTable
CREATE TABLE "billing_webhook_events" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "organisation_id" TEXT,
    "outcome" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "retired_tenant_databases" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" TEXT NOT NULL,
    "database" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "drop_after" TIMESTAMP(3) NOT NULL,
    "dropped_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retired_tenant_databases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organisation_plans_base316_organization_id_key" ON "organisation_plans"("base316_organization_id");

-- CreateIndex
CREATE INDEX "organisation_plans_base316_subscription_id_idx" ON "organisation_plans"("base316_subscription_id");

-- CreateIndex
CREATE INDEX "organisation_plans_base316_customer_id_idx" ON "organisation_plans"("base316_customer_id");

-- CreateIndex
CREATE INDEX "organisation_plans_plan_last_activity_at_idx" ON "organisation_plans"("plan", "last_activity_at");

-- CreateIndex
CREATE INDEX "billing_webhook_events_received_at_idx" ON "billing_webhook_events"("received_at");

-- CreateIndex
CREATE INDEX "retired_tenant_databases_dropped_at_drop_after_idx" ON "retired_tenant_databases"("dropped_at", "drop_after");

-- AddForeignKey
ALTER TABLE "organisation_plans" ADD CONSTRAINT "organisation_plans_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

