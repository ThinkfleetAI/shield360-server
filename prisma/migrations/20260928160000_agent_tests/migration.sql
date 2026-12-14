-- Agent tests: promptfoo-compatible suites kept per project, the targets they
-- call, and each run with its per-test results.

-- CreateTable
CREATE TABLE "agent_test_target" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_test_target_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_test_suite" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "builtin_key" TEXT,
    "config" TEXT NOT NULL,
    "target_id" TEXT,
    "schedule" TEXT,
    "next_run_at" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_test_suite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_test_run" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "suite_id" TEXT NOT NULL,
    "target_id" TEXT,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "requested_by" TEXT,
    "ci_context" JSONB NOT NULL DEFAULT '{}',
    "config_snapshot" TEXT NOT NULL,
    "total" INTEGER NOT NULL DEFAULT 0,
    "passed" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "errored" INTEGER NOT NULL DEFAULT 0,
    "pass_rate" DOUBLE PRECISION,
    "regressions" INTEGER NOT NULL DEFAULT 0,
    "regressed_tests" JSONB NOT NULL DEFAULT '[]',
    "previous_run_id" TEXT,
    "tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DOUBLE PRECISION,
    "error" TEXT,
    "runner_version" TEXT,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "lease_expires_at" TIMESTAMP(3),

    CONSTRAINT "agent_test_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_test_result" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "test_key" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "outcome" TEXT NOT NULL,
    "score" DOUBLE PRECISION,
    "error" TEXT,
    "assertions" JSONB NOT NULL DEFAULT '[]',
    "transcript" JSONB NOT NULL DEFAULT '{}',
    "latency_ms" INTEGER,
    "tokens" INTEGER,
    "category" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_test_result_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_test_target_project_id_idx" ON "agent_test_target"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "agent_test_target_database_config_id_name_key" ON "agent_test_target"("database_config_id", "name");

-- CreateIndex
CREATE INDEX "agent_test_suite_project_id_idx" ON "agent_test_suite"("project_id");

-- CreateIndex
CREATE INDEX "agent_test_suite_next_run_at_idx" ON "agent_test_suite"("next_run_at");

-- CreateIndex
CREATE UNIQUE INDEX "agent_test_suite_database_config_id_name_key" ON "agent_test_suite"("database_config_id", "name");

-- CreateIndex
CREATE INDEX "agent_test_run_suite_id_queued_at_idx" ON "agent_test_run"("suite_id", "queued_at");

-- CreateIndex
CREATE INDEX "agent_test_run_status_queued_at_idx" ON "agent_test_run"("status", "queued_at");

-- CreateIndex
CREATE INDEX "agent_test_run_project_id_queued_at_idx" ON "agent_test_run"("project_id", "queued_at");

-- CreateIndex
CREATE INDEX "agent_test_result_run_id_idx" ON "agent_test_result"("run_id");

-- AddForeignKey
ALTER TABLE "agent_test_target" ADD CONSTRAINT "agent_test_target_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_test_suite" ADD CONSTRAINT "agent_test_suite_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_test_suite" ADD CONSTRAINT "agent_test_suite_target_id_fkey" FOREIGN KEY ("target_id") REFERENCES "agent_test_target"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_test_run" ADD CONSTRAINT "agent_test_run_suite_id_fkey" FOREIGN KEY ("suite_id") REFERENCES "agent_test_suite"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_test_result" ADD CONSTRAINT "agent_test_result_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "agent_test_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

