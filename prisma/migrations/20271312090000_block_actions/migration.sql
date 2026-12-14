-- SHIELD: block everywhere — blocks fanned out to Edge, the Defend SDK feed,
-- RASP and external firewalls, and each layer's outcome. Safe to run twice.

CREATE TABLE IF NOT EXISTS "block_actions" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "actor_kind" TEXT NOT NULL,
    "actor_value" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "paths" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "scope" TEXT NOT NULL,
    "database_config_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "origin" TEXT NOT NULL,
    "reason" TEXT,
    "ttl_minutes" INTEGER NOT NULL,
    "widen_paths" BOOLEAN NOT NULL DEFAULT false,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "undone_at" TIMESTAMP(3),
    "undone_by_user_id" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "block_actions_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "block_actions_organisation_id_created_at_idx" ON "block_actions"("organisation_id", "created_at");
DO $$ BEGIN
    ALTER TABLE "block_actions" ADD CONSTRAINT "block_actions_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "block_action_targets" (
    "id" TEXT NOT NULL,
    "block_id" TEXT NOT NULL,
    "layer" TEXT NOT NULL,
    "database_config_id" TEXT,
    "target_ref" TEXT,
    "target_name" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "detail" TEXT,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "widened" BOOLEAN NOT NULL DEFAULT false,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "block_action_targets_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "block_action_targets_block_id_idx" ON "block_action_targets"("block_id");
DO $$ BEGIN
    ALTER TABLE "block_action_targets" ADD CONSTRAINT "block_action_targets_block_id_fkey" FOREIGN KEY ("block_id") REFERENCES "block_actions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
