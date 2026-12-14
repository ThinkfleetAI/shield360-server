-- SHIELD: Copilot integration. Additive only: three new tables. Nothing
-- existing is altered, and no row is read or written by this migration.
-- OAuth codes and tokens for the MCP gateway (hashes only), approval rules
-- for gateway tool calls, and the approval requests themselves.

-- CreateTable
CREATE TABLE "agent_oauth_token" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "user_id" TEXT,
    "kind" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "redirect_uri" TEXT,
    "code_challenge" TEXT,
    "scope" TEXT NOT NULL DEFAULT '',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_oauth_token_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gateway_approval_rule" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tool_patterns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "agent_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "channel_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expires_minutes" INTEGER NOT NULL DEFAULT 60,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gateway_approval_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gateway_approval" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "rule_id" TEXT,
    "agent_id" TEXT NOT NULL,
    "agent_name" TEXT NOT NULL,
    "requested_by_user_id" TEXT,
    "tool" TEXT NOT NULL,
    "args_hash" TEXT NOT NULL,
    "summary" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decided_by_user_id" TEXT,
    "decided_via" TEXT,
    "reason" TEXT NOT NULL DEFAULT '',
    "decided_at" TIMESTAMP(3),
    "used_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gateway_approval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "agent_oauth_token_token_hash_key" ON "agent_oauth_token"("token_hash");

-- CreateIndex
CREATE INDEX "agent_oauth_token_agent_id_idx" ON "agent_oauth_token"("agent_id");

-- CreateIndex
CREATE INDEX "agent_oauth_token_database_config_id_idx" ON "agent_oauth_token"("database_config_id");

-- CreateIndex
CREATE INDEX "agent_oauth_token_expires_at_idx" ON "agent_oauth_token"("expires_at");

-- CreateIndex
CREATE INDEX "gateway_approval_rule_database_config_id_idx" ON "gateway_approval_rule"("database_config_id");

-- CreateIndex
CREATE INDEX "gateway_approval_database_config_id_status_idx" ON "gateway_approval"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "gateway_approval_agent_id_tool_args_hash_idx" ON "gateway_approval"("agent_id", "tool", "args_hash");
