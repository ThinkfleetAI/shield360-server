-- SHIELD: verified MCP. The approved tool list of a service, pinned by its
-- hash and a signed statement, and a changed list held aside until approved.
-- Nullable columns only; nothing existing changes. Safe to run twice.

ALTER TABLE "tool_resource" ADD COLUMN IF NOT EXISTS "pinned_hash" TEXT;
ALTER TABLE "tool_resource" ADD COLUMN IF NOT EXISTS "pinned_at" TIMESTAMP(3);
ALTER TABLE "tool_resource" ADD COLUMN IF NOT EXISTS "pinned_by_user_id" TEXT;
ALTER TABLE "tool_resource" ADD COLUMN IF NOT EXISTS "pin_attestation" TEXT;
ALTER TABLE "tool_resource" ADD COLUMN IF NOT EXISTS "pending_catalog" JSONB;
ALTER TABLE "tool_resource" ADD COLUMN IF NOT EXISTS "pending_hash" TEXT;
ALTER TABLE "tool_resource" ADD COLUMN IF NOT EXISTS "pending_at" TIMESTAMP(3);
