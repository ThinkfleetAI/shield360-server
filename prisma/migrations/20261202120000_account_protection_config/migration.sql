-- Account Protection Config
CREATE TABLE "account_protection_configs" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "learning_days" INTEGER NOT NULL DEFAULT 14,
    "service_account_learning_days" INTEGER NOT NULL DEFAULT 7,
    "impossible_travel_speed_kph" INTEGER NOT NULL DEFAULT 900,
    "brute_force_threshold" INTEGER NOT NULL DEFAULT 10,
    "brute_force_window_minutes" INTEGER NOT NULL DEFAULT 15,
    "service_accounts" TEXT NOT NULL DEFAULT '[]',
    "webhook_url" TEXT,
    "email_address" TEXT,
    "teams_webhook_url" TEXT,
    "slack_webhook_url" TEXT,
    "pagerduty_routing_key" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "account_protection_configs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "account_protection_configs_database_config_id_key" ON "account_protection_configs"("database_config_id");
CREATE INDEX "account_protection_configs_organisation_id_idx" ON "account_protection_configs"("organisation_id");
