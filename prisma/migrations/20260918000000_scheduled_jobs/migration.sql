-- CreateTable
CREATE TABLE "scheduled_job" (
    "id" TEXT NOT NULL,
    "schedule" TEXT NOT NULL,
    "script_path" TEXT NOT NULL,
    "env_vars" TEXT NOT NULL DEFAULT '{}',
    "log_path" TEXT NOT NULL,
    "next_run_at" TIMESTAMP(3) NOT NULL,
    "locked_by" TEXT,
    "locked_until" TIMESTAMP(3),
    "last_run_at" TIMESTAMP(3),
    "last_status" TEXT,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scheduled_job_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "scheduled_job_next_run_at_idx" ON "scheduled_job"("next_run_at");

