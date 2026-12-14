-- SHIELD: response rules — rules that act on Edge traffic, their allow list,
-- what they did, and the organisation's AI auto-block setting. New tables
-- only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "response_settings" (
    "organisation_id" TEXT NOT NULL,
    "ai_auto_block" BOOLEAN NOT NULL DEFAULT false,
    "ai_threshold" DOUBLE PRECISION NOT NULL DEFAULT 0.9,
    "ai_actions" TEXT[] DEFAULT ARRAY['block']::TEXT[],
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "response_settings_pkey" PRIMARY KEY ("organisation_id")
);

CREATE TABLE IF NOT EXISTS "response_rules" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "mode" TEXT NOT NULL DEFAULT 'monitor',
    "trigger" TEXT NOT NULL,
    "group_by" TEXT NOT NULL,
    "threshold" DOUBLE PRECISION NOT NULL,
    "window_seconds" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "block_ttl_minutes" INTEGER NOT NULL DEFAULT 60,
    "cooldown_minutes" INTEGER NOT NULL DEFAULT 15,
    "require_approval" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "last_fired_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "response_rules_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "response_rules_database_config_id_enabled_idx" ON "response_rules"("database_config_id", "enabled");

CREATE TABLE IF NOT EXISTS "response_allow_entries" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "note" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "response_allow_entries_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "response_allow_entries_database_config_id_value_key" ON "response_allow_entries"("database_config_id", "value");

CREATE TABLE IF NOT EXISTS "response_actions" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "rule_name" TEXT NOT NULL,
    "target_kind" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "observed" DOUBLE PRECISION NOT NULL,
    "threshold" DOUBLE PRECISION NOT NULL,
    "window_seconds" INTEGER NOT NULL,
    "summary" JSONB NOT NULL DEFAULT '{}',
    "intended" TEXT NOT NULL,
    "ttl_minutes" INTEGER NOT NULL DEFAULT 60,
    "mode" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "reason" TEXT,
    "decided_by" TEXT NOT NULL,
    "ai_verdict" JSONB,
    "expires_at" TIMESTAMP(3),
    "decided_by_user_id" TEXT,
    "undone_at" TIMESTAMP(3),
    "undone_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "response_actions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "response_actions_database_config_id_created_at_idx" ON "response_actions"("database_config_id", "created_at");
CREATE INDEX IF NOT EXISTS "response_actions_database_config_id_outcome_expires_at_idx" ON "response_actions"("database_config_id", "outcome", "expires_at");
CREATE INDEX IF NOT EXISTS "response_actions_rule_id_target_created_at_idx" ON "response_actions"("rule_id", "target", "created_at");

CREATE TABLE IF NOT EXISTS "response_rule_runs" (
    "database_config_id" TEXT NOT NULL,
    "last_run_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "response_rule_runs_pkey" PRIMARY KEY ("database_config_id")
);
