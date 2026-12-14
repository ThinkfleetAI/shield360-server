-- SHIELD: AI app security — per-app policies served signed to the SDKs, and the MCP tools apps saw, pending approval.
CREATE TABLE "ai_security_app_policy" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "policy" JSONB NOT NULL DEFAULT '{}',
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_security_app_policy_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_security_app_policy_database_config_id_app_key" ON "ai_security_app_policy"("database_config_id", "app");

CREATE TABLE "ai_security_tool_pin" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "server" TEXT NOT NULL,
    "server_version" TEXT,
    "publisher" TEXT,
    "tool" TEXT NOT NULL,
    "description_hash" TEXT NOT NULL,
    "schema_hash" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "poisoning_score" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "poisoning_rules" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'pending',
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMP(3),

    CONSTRAINT "ai_security_tool_pin_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_security_tool_pin_identity_key" ON "ai_security_tool_pin"("database_config_id", "app", "server", "tool", "description_hash", "schema_hash");
CREATE INDEX "ai_security_tool_pin_database_config_id_app_status_idx" ON "ai_security_tool_pin"("database_config_id", "app", "status");

-- SHIELD: data retention — how long AI security findings are kept, per organisation and environment, and the purges a shorter period queues.
ALTER TABLE "data_retention_policy" ADD COLUMN "ai_security_retention_days" INTEGER;
ALTER TABLE "data_retention_override" ADD COLUMN "ai_security_retention_days" INTEGER;

CREATE TABLE "retention_purge_job" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "days" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimed_by" TEXT,
    "claimed_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "error" TEXT,
    "requested_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "retention_purge_job_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "retention_purge_job_status_created_at_idx" ON "retention_purge_job"("status", "created_at");
CREATE INDEX "retention_purge_job_database_config_id_idx" ON "retention_purge_job"("database_config_id");
