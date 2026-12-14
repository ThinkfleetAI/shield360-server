-- CreateTable
CREATE TABLE "hosted_usage" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "platform_ai_tokens" BIGINT NOT NULL DEFAULT 0,
    "platform_ai_cost_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "assistant_messages" INTEGER NOT NULL DEFAULT 0,
    "telemetry_spans" BIGINT NOT NULL DEFAULT 0,
    "telemetry_counted_at" TIMESTAMP(3),
    "ai_warned_at" TIMESTAMP(3),
    "ai_reached_at" TIMESTAMP(3),
    "telemetry_warned_at" TIMESTAMP(3),
    "telemetry_reached_at" TIMESTAMP(3),
    "telemetry_ceiling_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "hosted_usage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "hosted_usage_organisation_id_period_key" ON "hosted_usage"("organisation_id", "period");

-- AddForeignKey
ALTER TABLE "hosted_usage" ADD CONSTRAINT "hosted_usage_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
