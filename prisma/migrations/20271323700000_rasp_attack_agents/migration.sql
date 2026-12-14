-- SHIELD: AI attack agents (sdk/rasp/README.md "AI attack agents"): an app's
-- behavior threshold, mark time, deter Retry-After and the opt-in LLM
-- tripwire, as the signed config's `attackAgents`. `{}` is the SDK defaults.
ALTER TABLE "rasp_setting" ADD COLUMN IF NOT EXISTS "attack_agents" JSONB NOT NULL DEFAULT '{}';
