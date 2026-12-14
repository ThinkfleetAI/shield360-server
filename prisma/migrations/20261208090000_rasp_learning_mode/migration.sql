-- SHIELD: RASP learning mode: suggestions learned from stored reports, and each
-- environment's thresholds.
CREATE TABLE IF NOT EXISTS "rasp_learning_suggestion" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "attack" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "route" TEXT NOT NULL DEFAULT '',
    "proposal" JSONB NOT NULL DEFAULT '{}',
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'open',
    "decision_id" TEXT,
    "decision_evidence" JSONB,
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rasp_learning_suggestion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rasp_learning_suggestion_database_config_id_fingerprint_key" ON "rasp_learning_suggestion"("database_config_id", "fingerprint");
CREATE INDEX IF NOT EXISTS "rasp_learning_suggestion_database_config_id_status_idx" ON "rasp_learning_suggestion"("database_config_id", "status");

CREATE TABLE IF NOT EXISTS "rasp_learning_settings" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "window_days" INTEGER NOT NULL DEFAULT 14,
    "min_observations" INTEGER NOT NULL DEFAULT 20,
    "min_distinct_days" INTEGER NOT NULL DEFAULT 5,
    "last_run_at" TIMESTAMP(3),
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rasp_learning_settings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rasp_learning_settings_database_config_id_key" ON "rasp_learning_settings"("database_config_id");
