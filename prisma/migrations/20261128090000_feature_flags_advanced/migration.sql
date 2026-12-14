-- SHIELD: feature flags — segments, scheduled rollouts, automatic flips and experiments.
-- CreateTable
CREATE TABLE "feature_flag_segments" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "conditions" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feature_flag_segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feature_flag_schedules" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "flag_id" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "steps" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "next_run_at" TIMESTAMP(3),
    "locked_until" TIMESTAMP(3),
    "created_by_user_id" TEXT NOT NULL,
    "cancelled_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feature_flag_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feature_flag_automations" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "flag_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "trigger_type" TEXT NOT NULL,
    "budget_id" TEXT,
    "threshold" INTEGER,
    "detection_rule_id" TEXT,
    "action" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "cooldown_minutes" INTEGER NOT NULL DEFAULT 60,
    "last_fired_at" TIMESTAMP(3),
    "last_fired_key" TEXT,
    "last_outcome" TEXT,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feature_flag_automations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feature_flag_experiments" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "flag_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "hypothesis" TEXT NOT NULL DEFAULT '',
    "metric" JSONB NOT NULL,
    "control_variation" TEXT NOT NULL,
    "min_sample" INTEGER NOT NULL DEFAULT 100,
    "status" TEXT NOT NULL DEFAULT 'running',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stopped_at" TIMESTAMP(3),
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feature_flag_experiments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "feature_flag_segments_database_config_id_key_key" ON "feature_flag_segments"("database_config_id", "key");

-- CreateIndex
CREATE INDEX "feature_flag_schedules_database_config_id_flag_id_idx" ON "feature_flag_schedules"("database_config_id", "flag_id");

-- CreateIndex
CREATE INDEX "feature_flag_schedules_status_next_run_at_idx" ON "feature_flag_schedules"("status", "next_run_at");

-- CreateIndex
CREATE INDEX "feature_flag_automations_database_config_id_flag_id_idx" ON "feature_flag_automations"("database_config_id", "flag_id");

-- CreateIndex
CREATE INDEX "feature_flag_automations_budget_id_idx" ON "feature_flag_automations"("budget_id");

-- CreateIndex
CREATE INDEX "feature_flag_automations_detection_rule_id_idx" ON "feature_flag_automations"("detection_rule_id");

-- CreateIndex
CREATE INDEX "feature_flag_experiments_database_config_id_flag_id_idx" ON "feature_flag_experiments"("database_config_id", "flag_id");

-- AddForeignKey
ALTER TABLE "feature_flag_segments" ADD CONSTRAINT "feature_flag_segments_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feature_flag_schedules" ADD CONSTRAINT "feature_flag_schedules_flag_id_fkey" FOREIGN KEY ("flag_id") REFERENCES "feature_flags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feature_flag_automations" ADD CONSTRAINT "feature_flag_automations_flag_id_fkey" FOREIGN KEY ("flag_id") REFERENCES "feature_flags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feature_flag_experiments" ADD CONSTRAINT "feature_flag_experiments_flag_id_fkey" FOREIGN KEY ("flag_id") REFERENCES "feature_flags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

