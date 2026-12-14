-- SHIELD: inbound agents — Web Bot Auth. Each decision records what identified
-- the caller (its passport or a Web Bot Auth signature) and, for a signature,
-- the signer's Signature-Agent URL and key thumbprint. New columns with
-- defaults; existing rows read as "". Safe to run twice.

ALTER TABLE "inbound_agent_decision" ADD COLUMN IF NOT EXISTS "via" TEXT NOT NULL DEFAULT '';
ALTER TABLE "inbound_agent_decision" ADD COLUMN IF NOT EXISTS "signature_agent" TEXT NOT NULL DEFAULT '';
ALTER TABLE "inbound_agent_decision" ADD COLUMN IF NOT EXISTS "signature_key_id" TEXT NOT NULL DEFAULT '';
