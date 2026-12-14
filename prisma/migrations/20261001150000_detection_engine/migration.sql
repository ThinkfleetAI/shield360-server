-- SHIELD: detection rules — the rule engine's rules over time. A rule per
-- database config with its definition (threshold, baseline, sequence, first
-- seen or absence over a catalogued signal), actions, schedule, cooldown and
-- run state; every saved version of it; and, per rule and group, when it last
-- matched, for the cooldown. Group keys are keyed hashes, never the values.

-- CreateTable
CREATE TABLE "detection_rules" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL DEFAULT 'warning',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "definition" JSONB NOT NULL,
    "actions" JSONB NOT NULL DEFAULT '{}',
    "schedule_minutes" INTEGER NOT NULL DEFAULT 15,
    "cooldown_minutes" INTEGER NOT NULL DEFAULT 60,
    "template_key" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "last_run_at" TIMESTAMP(3),
    "next_run_at" TIMESTAMP(3),
    "last_match_at" TIMESTAMP(3),
    "last_match_count" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "last_error_at" TIMESTAMP(3),
    "consecutive_errors" INTEGER NOT NULL DEFAULT 0,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "detection_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "detection_rule_versions" (
    "id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "change" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changed_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "detection_rule_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "detection_group_states" (
    "id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "group_key" TEXT NOT NULL,
    "last_match_at" TIMESTAMP(3) NOT NULL,
    "last_value" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "matches" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "detection_group_states_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "detection_rules_database_config_id_idx" ON "detection_rules"("database_config_id");

-- CreateIndex
CREATE INDEX "detection_rules_enabled_next_run_at_idx" ON "detection_rules"("enabled", "next_run_at");

-- CreateIndex
CREATE UNIQUE INDEX "detection_rule_versions_rule_id_version_key" ON "detection_rule_versions"("rule_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "detection_group_states_rule_id_group_key_key" ON "detection_group_states"("rule_id", "group_key");

-- CreateIndex
CREATE INDEX "detection_group_states_last_match_at_idx" ON "detection_group_states"("last_match_at");

-- AddForeignKey
ALTER TABLE "detection_rules" ADD CONSTRAINT "detection_rules_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detection_rule_versions" ADD CONSTRAINT "detection_rule_versions_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "detection_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detection_group_states" ADD CONSTRAINT "detection_group_states_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "detection_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;
