-- SHIELD: Defend traps — automatic containment of agents that touch a fake MCP tool or credential (off by default). Safe to run twice.
ALTER TABLE "defend_settings" ADD COLUMN IF NOT EXISTS "contain_agents" BOOLEAN NOT NULL DEFAULT false;
