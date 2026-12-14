-- Agents that use tools through the Shield360 MCP gateway, the tools they
-- may be given, and what each has been granted.
CREATE TABLE "agent_identity" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "agent_key" TEXT,
    "token_hash" TEXT NOT NULL,
    "token_prefix" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "last_used_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "agent_identity_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "agent_identity_token_hash_key" ON "agent_identity"("token_hash");
CREATE UNIQUE INDEX "agent_identity_database_config_id_name_key" ON "agent_identity"("database_config_id", "name");
CREATE INDEX "agent_identity_database_config_id_idx" ON "agent_identity"("database_config_id");

CREATE TABLE "tool_resource" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "settings" JSONB NOT NULL DEFAULT '{}',
    "credentials" TEXT,
    "tool_catalog" JSONB NOT NULL DEFAULT '[]',
    "catalog_refreshed_at" TIMESTAMP(3),
    "catalog_error" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tool_resource_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "tool_resource_database_config_id_slug_key" ON "tool_resource"("database_config_id", "slug");
CREATE INDEX "tool_resource_database_config_id_idx" ON "tool_resource"("database_config_id");

CREATE TABLE "agent_grant" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "resource_kind" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "tools" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expires_at" TIMESTAMP(3),
    "created_by_user_id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_grant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "agent_grant_agent_id_resource_kind_resource_id_key" ON "agent_grant"("agent_id", "resource_kind", "resource_id");
CREATE INDEX "agent_grant_database_config_id_idx" ON "agent_grant"("database_config_id");
ALTER TABLE "agent_grant" ADD CONSTRAINT "agent_grant_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_identity"("id") ON DELETE CASCADE ON UPDATE CASCADE;
