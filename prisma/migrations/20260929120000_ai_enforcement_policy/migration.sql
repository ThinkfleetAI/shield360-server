-- AI enforcement in managed browsers (the Shield360 browser extension).
--
-- What happens when a prompt to an AI site holds sensitive data (off | warn |
-- mask | block), per-kind overrides of that, which AI tools people may use
-- (allow | warn | block per vendor, JSON), and whether a warned person may send
-- anyway with a reason. Everything starts off: nothing is blocked or masked
-- until an administrator chooses to.
ALTER TABLE "collector_policy" ADD COLUMN "ai_guard" TEXT NOT NULL DEFAULT 'off';
ALTER TABLE "collector_policy" ADD COLUMN "ai_guard_kinds" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "collector_policy" ADD COLUMN "ai_tools" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "collector_policy" ADD COLUMN "ai_warn_override" BOOLEAN NOT NULL DEFAULT true;

-- A browser enrols as a device of its own. Every device enrolled so far is a
-- machine running the collector.
ALTER TABLE "collector_device" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'machine';
