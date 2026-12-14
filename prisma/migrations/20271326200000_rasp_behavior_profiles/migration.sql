-- SHIELD: behavior profiles: each app's profile settings and learning state, what its SDK
-- observed at its sinks (aggregated masked shapes, bounded per app), and its profile entries.
CREATE TABLE IF NOT EXISTS "rasp_behavior_profile" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'off',
    "learning_days" INTEGER NOT NULL DEFAULT 14,
    "relearn_days" INTEGER NOT NULL DEFAULT 3,
    "block_categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "learning_started_at" TIMESTAMP(3),
    "learning_until" TIMESTAMP(3),
    "profile_built_at" TIMESTAMP(3),
    "profile_version" INTEGER NOT NULL DEFAULT 0,
    "app_version" TEXT NOT NULL DEFAULT '',
    "relearn_version" TEXT NOT NULL DEFAULT '',
    "relearn_started_at" TIMESTAMP(3),
    "relearn_until" TIMESTAMP(3),
    "dropped_shapes" INTEGER NOT NULL DEFAULT 0,
    "last_report_at" TIMESTAMP(3),
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rasp_behavior_profile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rasp_behavior_profile_key" ON "rasp_behavior_profile"("database_config_id", "app");
CREATE INDEX IF NOT EXISTS "rasp_behavior_profile_mode_idx" ON "rasp_behavior_profile"("mode");

CREATE TABLE IF NOT EXISTS "rasp_behavior_observation" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "shape" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "first_seen" TIMESTAMP(3) NOT NULL,
    "last_seen" TIMESTAMP(3) NOT NULL,
    "first_version" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rasp_behavior_observation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rasp_behavior_observation_key" ON "rasp_behavior_observation"("database_config_id", "app", "route", "category", "shape");
CREATE INDEX IF NOT EXISTS "rasp_behavior_observation_seen_idx" ON "rasp_behavior_observation"("database_config_id", "app", "last_seen");

CREATE TABLE IF NOT EXISTS "rasp_behavior_entry" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "shape" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "source_version" TEXT NOT NULL DEFAULT '',
    "decision_id" TEXT,
    "removed_at" TIMESTAMP(3),
    "removed_by_decision_id" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rasp_behavior_entry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rasp_behavior_entry_key" ON "rasp_behavior_entry"("database_config_id", "app", "route", "category", "shape");
CREATE INDEX IF NOT EXISTS "rasp_behavior_entry_status_idx" ON "rasp_behavior_entry"("database_config_id", "app", "status");
