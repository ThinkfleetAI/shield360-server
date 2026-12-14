-- SHIELD: behavior learning: learned traffic profiles, anomalies, discovered
-- behaviors, each environment's learning state, and the organisation's opt-in
-- for anomaly rules to act by themselves.
CREATE TABLE IF NOT EXISTS "behavior_profiles" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "subject_kind" TEXT NOT NULL,
    "subject_key" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "app" TEXT NOT NULL DEFAULT '',
    "model" JSONB NOT NULL,
    "volume" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "windows" INTEGER NOT NULL DEFAULT 0,
    "first_event_at" TIMESTAMP(3),
    "last_event_at" TIMESTAMP(3),
    "learned_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "behavior_profiles_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "behavior_profiles_subject_key" ON "behavior_profiles"("database_config_id", "subject_kind", "subject_key");
CREATE INDEX IF NOT EXISTS "behavior_profiles_volume_idx" ON "behavior_profiles"("database_config_id", "subject_kind", "volume");

CREATE TABLE IF NOT EXISTS "behavior_anomalies" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "subject_kind" TEXT NOT NULL,
    "subject_key" TEXT NOT NULL,
    "app" TEXT NOT NULL DEFAULT '',
    "window_start" TIMESTAMP(3) NOT NULL,
    "window_end" TIMESTAMP(3) NOT NULL,
    "detected_at" TIMESTAMP(3) NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "severity" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "factors" JSONB NOT NULL DEFAULT '[]',
    "provenance" JSONB NOT NULL DEFAULT '{}',
    "observation" JSONB NOT NULL DEFAULT '{}',
    "block_target" TEXT,
    "protect" JSONB,
    "status_changed_at" TIMESTAMP(3),
    "status_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "behavior_anomalies_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "behavior_anomalies_status_idx" ON "behavior_anomalies"("database_config_id", "status", "window_start");
CREATE INDEX IF NOT EXISTS "behavior_anomalies_subject_idx" ON "behavior_anomalies"("database_config_id", "subject_kind", "subject_key", "window_end");

CREATE TABLE IF NOT EXISTS "behavior_patterns" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "subject_kind" TEXT NOT NULL,
    "subject_key" TEXT NOT NULL,
    "app" TEXT NOT NULL DEFAULT '',
    "detail" JSONB NOT NULL,
    "support" DOUBLE PRECISION NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "label" TEXT NOT NULL DEFAULT 'unlabeled',
    "label_history" JSONB NOT NULL DEFAULT '[]',
    "labeled_at" TIMESTAMP(3),
    "labeled_by_user_id" TEXT,
    "valid_from" TIMESTAMP(3) NOT NULL,
    "valid_to" TIMESTAMP(3),
    "learned_at" TIMESTAMP(3) NOT NULL,
    "last_confirmed_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "behavior_patterns_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "behavior_patterns_signature_key" ON "behavior_patterns"("database_config_id", "signature");
CREATE INDEX IF NOT EXISTS "behavior_patterns_valid_to_idx" ON "behavior_patterns"("database_config_id", "valid_to");

CREATE TABLE IF NOT EXISTS "behavior_learn_state" (
    "database_config_id" TEXT NOT NULL,
    "edge_until" TIMESTAMP(3),
    "rollup_until" TIMESTAMP(3),
    "patterns_at" TIMESTAMP(3),
    "gaps" JSONB NOT NULL DEFAULT '[]',
    "status" JSONB NOT NULL DEFAULT '{}',
    "run_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "behavior_learn_state_pkey" PRIMARY KEY ("database_config_id")
);

CREATE TABLE IF NOT EXISTS "behavior_protect_settings" (
    "organisation_id" TEXT NOT NULL,
    "auto_act" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "behavior_protect_settings_pkey" PRIMARY KEY ("organisation_id")
);
