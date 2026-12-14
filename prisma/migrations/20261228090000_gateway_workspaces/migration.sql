-- SHIELD: gateway workspaces — curated MCP endpoints (/api/mcp/w/<slug>)
-- that narrow an agent's granted tools and carry instructions and prompts.
-- A new table only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "gateway_workspace" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "instructions" TEXT NOT NULL DEFAULT '',
    "tools" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "all_agents" BOOLEAN NOT NULL DEFAULT false,
    "agent_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "prompts" JSONB NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gateway_workspace_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "gateway_workspace_database_config_id_slug_key" ON "gateway_workspace"("database_config_id", "slug");
CREATE INDEX IF NOT EXISTS "gateway_workspace_database_config_id_idx" ON "gateway_workspace"("database_config_id");
