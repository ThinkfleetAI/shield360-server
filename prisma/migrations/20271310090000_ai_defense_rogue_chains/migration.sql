-- SHIELD: AI Defense phase 3 — rogue score per agent (with history),
-- automatic containment records, attack chains of external actors, the
-- organization's containment settings and the backstop run's claim. New
-- tables only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "ai_defense_settings" (
    "organisation_id" TEXT NOT NULL,
    "agent_mode" TEXT NOT NULL DEFAULT 'monitor',
    "agent_threshold" INTEGER NOT NULL DEFAULT 80,
    "agent_kill" BOOLEAN NOT NULL DEFAULT false,
    "exempt_agent_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "chain_mode" TEXT NOT NULL DEFAULT 'monitor',
    "chain_threshold" DOUBLE PRECISION NOT NULL DEFAULT 0.85,
    "chain_action" TEXT NOT NULL DEFAULT 'block',
    "chain_ttl_minutes" INTEGER NOT NULL DEFAULT 60,
    "max_actions_per_run" INTEGER NOT NULL DEFAULT 5,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_defense_settings_pkey" PRIMARY KEY ("organisation_id")
);

CREATE TABLE IF NOT EXISTS "agent_rogue_scores" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "agent_name" TEXT NOT NULL DEFAULT '',
    "score" INTEGER NOT NULL,
    "level" TEXT NOT NULL,
    "factors" JSONB NOT NULL DEFAULT '[]',
    "baseline_ready" BOOLEAN NOT NULL DEFAULT false,
    "baseline" JSONB,
    "baseline_at" TIMESTAMP(3),
    "window_start" TIMESTAMP(3) NOT NULL,
    "computed_at" TIMESTAMP(3) NOT NULL,
    "acknowledged_at" TIMESTAMP(3),
    "acknowledged_score" INTEGER,
    "acknowledged_by" TEXT,

    CONSTRAINT "agent_rogue_scores_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "agent_rogue_scores_database_config_id_agent_id_key" ON "agent_rogue_scores"("database_config_id", "agent_id");
CREATE INDEX IF NOT EXISTS "agent_rogue_scores_database_config_id_score_idx" ON "agent_rogue_scores"("database_config_id", "score");

CREATE TABLE IF NOT EXISTS "agent_rogue_score_history" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "computed_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_rogue_score_history_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "agent_rogue_score_history_database_config_id_agent_id_compu_idx" ON "agent_rogue_score_history"("database_config_id", "agent_id", "computed_at");
CREATE INDEX IF NOT EXISTS "agent_rogue_score_history_computed_at_idx" ON "agent_rogue_score_history"("computed_at");

CREATE TABLE IF NOT EXISTS "agent_containments" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "agent_name" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "threshold" INTEGER NOT NULL,
    "factors" JSONB NOT NULL DEFAULT '[]',
    "suspended_grants" JSONB NOT NULL DEFAULT '[]',
    "suspended_data" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "suspended_at" TIMESTAMP(3),
    "killed" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "decided_by" TEXT NOT NULL DEFAULT 'system',
    "acting_user_id" TEXT,
    "decided_by_user_id" TEXT,
    "detected_at" TIMESTAMP(3) NOT NULL,
    "time_to_contain_ms" INTEGER,
    "released_at" TIMESTAMP(3),
    "released_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_containments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "agent_containments_database_config_id_agent_id_created_at_idx" ON "agent_containments"("database_config_id", "agent_id", "created_at");
CREATE INDEX IF NOT EXISTS "agent_containments_database_config_id_status_idx" ON "agent_containments"("database_config_id", "status");

CREATE TABLE IF NOT EXISTS "attack_chains" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "actor_kind" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "stages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "pace" TEXT NOT NULL DEFAULT 'unknown',
    "breadth" INTEGER NOT NULL DEFAULT 0,
    "mutation" INTEGER NOT NULL DEFAULT 0,
    "likelihood" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "confirmed" BOOLEAN NOT NULL DEFAULT false,
    "fast_path" TEXT,
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "state" JSONB NOT NULL DEFAULT '{}',
    "detected_at" TIMESTAMP(3) NOT NULL,
    "first_seen" TIMESTAMP(3) NOT NULL,
    "last_seen" TIMESTAMP(3) NOT NULL,
    "response_action_id" TEXT,
    "time_to_contain_ms" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "attack_chains_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "attack_chains_database_config_id_actor_kind_actor_key" ON "attack_chains"("database_config_id", "actor_kind", "actor");
CREATE INDEX IF NOT EXISTS "attack_chains_database_config_id_last_seen_idx" ON "attack_chains"("database_config_id", "last_seen");

CREATE TABLE IF NOT EXISTS "ai_defense_runs" (
    "database_config_id" TEXT NOT NULL,
    "last_run_at" TIMESTAMP(3) NOT NULL,
    "edge_read_to" TIMESTAMP(3),
    "ingest_seen_at" TIMESTAMP(3),

    CONSTRAINT "ai_defense_runs_pkey" PRIMARY KEY ("database_config_id")
);
