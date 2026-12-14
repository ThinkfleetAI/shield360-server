-- Edit policy for coding agents: protected paths, review-required paths, and
-- expensive patterns, evaluated by the hooks at the moment of the edit.
ALTER TABLE "collector_policy" ADD COLUMN "edit_rules" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "collector_policy" ADD COLUMN "edit_cost_patterns" TEXT NOT NULL DEFAULT 'off';
