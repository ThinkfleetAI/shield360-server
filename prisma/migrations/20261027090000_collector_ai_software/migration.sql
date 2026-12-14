-- SHIELD: AI software inventory — additive only.
-- Whether collectors look for installed AI apps, local model runtimes, editor
-- AI extensions and configured MCP servers (names only). On by default.
ALTER TABLE "collector_policy" ADD COLUMN "ai_software" BOOLEAN NOT NULL DEFAULT true;
-- A person's narrowing of it: off | on, or null to follow the organisation.
ALTER TABLE "collection_override" ADD COLUMN "ai_software_level" TEXT;
