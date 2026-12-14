-- What coding agents (Claude Code, Codex, Cursor) may send to their models:
-- off | warn | block, and whether reads of secret files are checked too.
ALTER TABLE "collector_policy" ADD COLUMN "agent_guard" TEXT NOT NULL DEFAULT 'off';
ALTER TABLE "collector_policy" ADD COLUMN "agent_guard_files" BOOLEAN NOT NULL DEFAULT true;
