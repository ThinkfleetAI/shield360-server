-- SHIELD: inbound agents — a receiver's policy for the agents that call it
-- with an agent passport, and the inbound decision log the SDK verifiers
-- report to. Names, ids, codes and scopes only: never a passport, a header,
-- a body or a query string.

CREATE TABLE "inbound_agent_policy" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'observe',
    "require_agent" BOOLEAN NOT NULL DEFAULT false,
    "operators" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "require_on_behalf_of" BOOLEAN NOT NULL DEFAULT false,
    "online" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inbound_agent_policy_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "inbound_agent_decision" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "decision" TEXT NOT NULL,
    "blocked" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL DEFAULT '',
    "agent_id" TEXT NOT NULL DEFAULT '',
    "agent_name" TEXT NOT NULL DEFAULT '',
    "operator_id" TEXT NOT NULL DEFAULT '',
    "operator_name" TEXT NOT NULL DEFAULT '',
    "operator_domain" TEXT NOT NULL DEFAULT '',
    "on_behalf_of_id" TEXT NOT NULL DEFAULT '',
    "on_behalf_of_domain" TEXT NOT NULL DEFAULT '',
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "issuer" TEXT NOT NULL DEFAULT '',
    "passport_id" TEXT NOT NULL DEFAULT '',
    "expires_at" TIMESTAMP(3),
    "route" TEXT NOT NULL DEFAULT '',
    "method" TEXT NOT NULL DEFAULT '',
    "receiver" TEXT NOT NULL DEFAULT '',
    "checked_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inbound_agent_decision_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "inbound_agent_policy_database_config_id_key" ON "inbound_agent_policy"("database_config_id");
CREATE INDEX "inbound_agent_decision_database_config_id_checked_at_idx" ON "inbound_agent_decision"("database_config_id", "checked_at");
CREATE INDEX "inbound_agent_decision_database_config_id_operator_id_checked_at_idx" ON "inbound_agent_decision"("database_config_id", "operator_id", "checked_at");
CREATE INDEX "inbound_agent_decision_database_config_id_agent_id_checked_at_idx" ON "inbound_agent_decision"("database_config_id", "agent_id", "checked_at");
CREATE INDEX "inbound_agent_decision_created_at_idx" ON "inbound_agent_decision"("created_at");
