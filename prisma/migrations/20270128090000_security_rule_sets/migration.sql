-- SHIELD: security rules engine — each environment's unified security rule
-- set, one row per version. A new table only; nothing existing changes. Safe
-- to run twice.

CREATE TABLE IF NOT EXISTS "security_rule_set_versions" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "rules" JSONB NOT NULL,
    "app_routes" JSONB NOT NULL DEFAULT '{}',
    "hash" TEXT NOT NULL,
    "change" TEXT NOT NULL DEFAULT 'updated',
    "source" TEXT NOT NULL DEFAULT 'direct',
    "comment" TEXT NOT NULL DEFAULT '',
    "changed_by_user_id" TEXT,
    "approved_by_user_id" TEXT,
    "rolled_back_from_version" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "security_rule_set_versions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "security_rule_set_versions_database_config_id_version_key" ON "security_rule_set_versions"("database_config_id", "version");

DO $$ BEGIN
    ALTER TABLE "security_rule_set_versions" ADD CONSTRAINT "security_rule_set_versions_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
