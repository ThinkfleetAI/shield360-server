-- SHIELD: crawler handling — the environment's crawler settings for Edge, and
-- the operators' published crawler IP ranges (global). Safe to run twice.
CREATE TABLE IF NOT EXISTS "edge_crawler_settings" (
    "database_config_id" TEXT NOT NULL,
    "settings" JSONB NOT NULL,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "edge_crawler_settings_pkey" PRIMARY KEY ("database_config_id")
);

CREATE TABLE IF NOT EXISTS "crawler_range_sets" (
    "set" TEXT NOT NULL,
    "prefixes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source_created_at" TEXT,
    "fetched_at" TIMESTAMP(3),
    "last_tried_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    CONSTRAINT "crawler_range_sets_pkey" PRIMARY KEY ("set")
);
