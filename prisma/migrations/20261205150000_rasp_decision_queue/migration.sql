-- SHIELD: RASP decision queue: route-scoped virtual patches on an app's settings,
-- and the reviewers' decisions (each undoable).
ALTER TABLE "rasp_setting" ADD COLUMN IF NOT EXISTS "patches" JSONB NOT NULL DEFAULT '[]';

CREATE TABLE IF NOT EXISTS "rasp_queue_decision" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "attack" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "route" TEXT NOT NULL DEFAULT '',
    "action" TEXT NOT NULL,
    "change" JSONB NOT NULL DEFAULT '{}',
    "note" TEXT,
    "snooze_until" TIMESTAMP(3),
    "decided_by_user_id" TEXT,
    "undone_at" TIMESTAMP(3),
    "undone_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rasp_queue_decision_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "rasp_queue_decision_key_idx" ON "rasp_queue_decision"("database_config_id", "app", "attack", "rule", "route");
CREATE INDEX IF NOT EXISTS "rasp_queue_decision_open_idx" ON "rasp_queue_decision"("database_config_id", "undone_at");
