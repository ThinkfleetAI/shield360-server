-- SHIELD: Claude plan limits and extra usage, as Claude Code reported them
-- (~/.claude.json cachedUsageUtilization). One row per distinct fetch per
-- machine; the account is known only by an unkeyed hash of its UUID. Extra
-- usage is derived per account as the highest monthly total reported by any
-- machine, never summed across machines.

-- CreateTable
CREATE TABLE "ai_plan_usage_reading" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "account_hash" TEXT NOT NULL,
    "user_name" TEXT NOT NULL,
    "host_name" TEXT NOT NULL,
    "tool" TEXT NOT NULL DEFAULT 'claude-code',
    "plan" TEXT NOT NULL DEFAULT '',
    "tier" TEXT NOT NULL DEFAULT '',
    "fetched_at" TIMESTAMP(3) NOT NULL,
    "anchor_day" INTEGER,
    "five_hour_util" DOUBLE PRECISION,
    "five_hour_resets_at" TIMESTAMP(3),
    "five_hour_locked" TEXT NOT NULL DEFAULT '',
    "seven_day_util" DOUBLE PRECISION,
    "seven_day_resets_at" TIMESTAMP(3),
    "seven_day_locked" TEXT NOT NULL DEFAULT '',
    "extra_status" TEXT NOT NULL DEFAULT '',
    "extra_enabled" BOOLEAN,
    "extra_used" DOUBLE PRECISION,
    "extra_currency" TEXT NOT NULL DEFAULT '',
    "extra_monthly_limit" DOUBLE PRECISION,
    "extra_cap_reached" BOOLEAN NOT NULL DEFAULT false,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_plan_usage_reading_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_plan_usage_reading_key" ON "ai_plan_usage_reading"("database_config_id", "account_hash", "host_name", "fetched_at");

-- CreateIndex
CREATE INDEX "ai_plan_usage_reading_config_time_idx" ON "ai_plan_usage_reading"("database_config_id", "fetched_at");

-- CreateIndex
CREATE INDEX "ai_plan_usage_reading_account_idx" ON "ai_plan_usage_reading"("database_config_id", "account_hash", "fetched_at");

-- AddForeignKey
ALTER TABLE "ai_plan_usage_reading" ADD CONSTRAINT "ai_plan_usage_reading_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
