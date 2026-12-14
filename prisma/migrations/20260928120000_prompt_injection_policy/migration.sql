-- Prompt-injection protection: what coding-agent hooks and the MCP gateway do
-- when content looks like prompt injection (off | warn | block), and whether
-- borderline content is also sent to the evaluation provider's model.
--
-- Both modes default to "warn": detections are recorded (and, in the gateway,
-- annotated for the agent) but nothing is stopped until an administrator
-- chooses block. The model check is off: it sends content to a third party.
ALTER TABLE "collector_policy" ADD COLUMN "injection_mode" TEXT NOT NULL DEFAULT 'warn';
ALTER TABLE "collector_policy" ADD COLUMN "gateway_injection_mode" TEXT NOT NULL DEFAULT 'warn';
ALTER TABLE "collector_policy" ADD COLUMN "injection_llm_check" BOOLEAN NOT NULL DEFAULT false;
