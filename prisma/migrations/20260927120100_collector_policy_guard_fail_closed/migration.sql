-- With the coding-agent guard on block, whether a machine that cannot read its
-- policy refuses prompts (fail closed) or allows them (fail open, the default).
ALTER TABLE "collector_policy" ADD COLUMN "guard_fail_closed" BOOLEAN NOT NULL DEFAULT false;
