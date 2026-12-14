-- SHIELD: SOAR playbooks, threat intel (feeds, indicators, matches) and entity
-- risk scores. New tables only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "security_playbooks" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "dry_run" BOOLEAN NOT NULL DEFAULT true,
    "trigger" JSONB NOT NULL DEFAULT '{}',
    "steps" JSONB NOT NULL DEFAULT '[]',
    "max_runs_per_hour" INTEGER NOT NULL DEFAULT 10,
    "containments_per_hour" INTEGER NOT NULL DEFAULT 3,
    "containment_window_at" TIMESTAMP(3),
    "containment_count" INTEGER NOT NULL DEFAULT 0,
    "template_key" TEXT,
    "suppressed_runs" INTEGER NOT NULL DEFAULT 0,
    "last_run_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "security_playbooks_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "security_playbooks_database_config_id_enabled_idx" ON "security_playbooks"("database_config_id", "enabled");

CREATE TABLE IF NOT EXISTS "security_playbook_runs" (
    "id" TEXT NOT NULL,
    "playbook_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "trigger_key" TEXT NOT NULL,
    "trigger_type" TEXT NOT NULL,
    "subject" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "dry_run" BOOLEAN NOT NULL DEFAULT false,
    "steps" JSONB NOT NULL DEFAULT '[]',
    "step_index" INTEGER NOT NULL DEFAULT 0,
    "context" JSONB NOT NULL DEFAULT '{}',
    "locked_until" TIMESTAMP(3),
    "approval_requested_at" TIMESTAMP(3),
    "started_by_user_id" TEXT,
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "security_playbook_runs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "security_playbook_runs_playbook_id_trigger_key_key" ON "security_playbook_runs"("playbook_id", "trigger_key");
CREATE INDEX IF NOT EXISTS "security_playbook_runs_database_config_id_created_at_idx" ON "security_playbook_runs"("database_config_id", "created_at");
CREATE INDEX IF NOT EXISTS "security_playbook_runs_status_locked_until_idx" ON "security_playbook_runs"("status", "locked_until");
DO $$ BEGIN
    ALTER TABLE "security_playbook_runs" ADD CONSTRAINT "security_playbook_runs_playbook_id_fkey" FOREIGN KEY ("playbook_id") REFERENCES "security_playbooks"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "security_playbook_settings" (
    "organisation_id" TEXT NOT NULL,
    "allow_auto_contain" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "security_playbook_settings_pkey" PRIMARY KEY ("organisation_id")
);

CREATE TABLE IF NOT EXISTS "threat_intel_feeds" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "collection" TEXT NOT NULL DEFAULT '',
    "credential" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "enforce_at_edge" BOOLEAN NOT NULL DEFAULT false,
    "default_confidence" INTEGER NOT NULL DEFAULT 50,
    "ttl_days" INTEGER NOT NULL DEFAULT 30,
    "refresh_minutes" INTEGER NOT NULL DEFAULT 360,
    "last_fetched_at" TIMESTAMP(3),
    "last_status" TEXT NOT NULL DEFAULT 'never',
    "last_error" TEXT,
    "indicator_count" INTEGER NOT NULL DEFAULT 0,
    "cursor" TEXT,
    "locked_until" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "threat_intel_feeds_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "threat_intel_feeds_database_config_id_idx" ON "threat_intel_feeds"("database_config_id");
CREATE INDEX IF NOT EXISTS "threat_intel_feeds_enabled_last_fetched_at_idx" ON "threat_intel_feeds"("enabled", "last_fetched_at");

CREATE TABLE IF NOT EXISTS "threat_intel_indicators" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "feed_id" TEXT,
    "source_key" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "confidence" INTEGER NOT NULL DEFAULT 50,
    "source" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    CONSTRAINT "threat_intel_indicators_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "threat_intel_indicators_database_config_id_source_key_type_value_key" ON "threat_intel_indicators"("database_config_id", "source_key", "type", "value");
CREATE INDEX IF NOT EXISTS "threat_intel_indicators_database_config_id_type_expires_at_idx" ON "threat_intel_indicators"("database_config_id", "type", "expires_at");
CREATE INDEX IF NOT EXISTS "threat_intel_indicators_feed_id_idx" ON "threat_intel_indicators"("feed_id");
DO $$ BEGIN
    ALTER TABLE "threat_intel_indicators" ADD CONSTRAINT "threat_intel_indicators_feed_id_fkey" FOREIGN KEY ("feed_id") REFERENCES "threat_intel_feeds"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "threat_intel_matches" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "indicator_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "confidence" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "first_at" TIMESTAMP(3) NOT NULL,
    "last_at" TIMESTAMP(3) NOT NULL,
    "alerted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "threat_intel_matches_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "threat_intel_matches_database_config_id_indicator_id_field_key" ON "threat_intel_matches"("database_config_id", "indicator_id", "field");
CREATE INDEX IF NOT EXISTS "threat_intel_matches_database_config_id_last_at_idx" ON "threat_intel_matches"("database_config_id", "last_at");

CREATE TABLE IF NOT EXISTS "security_entity_risks" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "factors" JSONB NOT NULL DEFAULT '[]',
    "computed_at" TIMESTAMP(3) NOT NULL,
    "peak_score" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "security_entity_risks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "security_entity_risks_database_config_id_entity_type_entity_key_key" ON "security_entity_risks"("database_config_id", "entity_type", "entity_key");
CREATE INDEX IF NOT EXISTS "security_entity_risks_database_config_id_score_idx" ON "security_entity_risks"("database_config_id", "score");

CREATE TABLE IF NOT EXISTS "security_automation_state" (
    "database_config_id" TEXT NOT NULL,
    "matched_at" TIMESTAMP(3),
    "scored_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "security_automation_state_pkey" PRIMARY KEY ("database_config_id")
);
