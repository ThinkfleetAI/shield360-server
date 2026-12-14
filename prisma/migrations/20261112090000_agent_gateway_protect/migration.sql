-- SHIELD: Shield Protect — the mandatory authorization boundary in the MCP
-- gateway: an enforcement mode per environment, structured action policies,
-- an action ledger written before each call runs, cumulative-limit
-- reservations, approvals bound to a policy version, and grants that say
-- "every tool" explicitly.

-- AlterTable: a grant that named no tools meant every tool. Say so, so an
-- empty list can mean "no tool" from now on without changing any grant.
ALTER TABLE "agent_grant" ADD COLUMN "all_tools" BOOLEAN NOT NULL DEFAULT false;
UPDATE "agent_grant" SET "all_tools" = true WHERE cardinality("tools") = 0;

-- AlterTable: approvals bound to the policy version they were asked under.
ALTER TABLE "gateway_approval" ADD COLUMN "policy_version" TEXT NOT NULL DEFAULT '',
ADD COLUMN "policy_id" TEXT,
ADD COLUMN "used_by_action_id" TEXT;

-- CreateTable
CREATE TABLE "gateway_protect_settings" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'observe',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gateway_protect_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_action_policy" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "tool_patterns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "agent_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "effect" TEXT NOT NULL DEFAULT 'deny',
    "conditions" JSONB NOT NULL DEFAULT '[]',
    "limits" JSONB NOT NULL DEFAULT '[]',
    "approval_channel_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "approval_expires_minutes" INTEGER NOT NULL DEFAULT 60,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_action_policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gateway_action" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "agent_name" TEXT NOT NULL DEFAULT '',
    "session_id" TEXT NOT NULL DEFAULT '',
    "tool" TEXT NOT NULL,
    "resource_kind" TEXT NOT NULL DEFAULT '',
    "resource_id" TEXT NOT NULL DEFAULT '',
    "action" TEXT NOT NULL DEFAULT '',
    "args_digest" TEXT NOT NULL DEFAULT '',
    "args_bytes" INTEGER NOT NULL DEFAULT 0,
    "mode" TEXT NOT NULL DEFAULT 'observe',
    "status" TEXT NOT NULL,
    "enforced" BOOLEAN NOT NULL DEFAULT true,
    "reason_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "decision_id" TEXT,
    "policy_version" TEXT NOT NULL DEFAULT '',
    "policy_id" TEXT,
    "approval_id" TEXT,
    "error_code" TEXT NOT NULL DEFAULT '',
    "error_summary" TEXT NOT NULL DEFAULT '',
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "duration_ms" INTEGER NOT NULL DEFAULT 0,
    "reconciled_at" TIMESTAMP(3),
    "reconciled_by_user_id" TEXT,
    "reconcile_note" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gateway_action_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gateway_action_reservation" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "action_id" TEXT NOT NULL,
    "policy_id" TEXT NOT NULL,
    "limit_key" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'agent',
    "amount" DOUBLE PRECISION NOT NULL,
    "released" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gateway_action_reservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "gateway_protect_settings_database_config_id_key" ON "gateway_protect_settings"("database_config_id");

-- CreateIndex
CREATE INDEX "agent_action_policy_database_config_id_enabled_priority_idx" ON "agent_action_policy"("database_config_id", "enabled", "priority");

-- CreateIndex
CREATE INDEX "gateway_action_database_config_id_created_at_idx" ON "gateway_action"("database_config_id", "created_at");

-- CreateIndex
CREATE INDEX "gateway_action_database_config_id_agent_id_created_at_idx" ON "gateway_action"("database_config_id", "agent_id", "created_at");

-- CreateIndex
CREATE INDEX "gateway_action_database_config_id_status_idx" ON "gateway_action"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "gateway_action_reservation_database_config_id_policy_id_lim_idx" ON "gateway_action_reservation"("database_config_id", "policy_id", "limit_key", "created_at");

-- CreateIndex
CREATE INDEX "gateway_action_reservation_action_id_idx" ON "gateway_action_reservation"("action_id");

-- AddForeignKey
ALTER TABLE "gateway_protect_settings" ADD CONSTRAINT "gateway_protect_settings_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
