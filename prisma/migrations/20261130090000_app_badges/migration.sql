-- SHIELD: "Secured by Shield360" badge — one app's public badge per environment.
CREATE TABLE "app_badges" (
    "id" TEXT NOT NULL,
    "public_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "display_name" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "checks" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowed_domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "show_organisation" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "results" JSONB,
    "evaluated_at" TIMESTAMP(3),
    "last_verified_at" TIMESTAMP(3),
    "failing_since" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_badges_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "app_badges_public_id_key" ON "app_badges"("public_id");
CREATE UNIQUE INDEX "app_badges_database_config_id_app_key" ON "app_badges"("database_config_id", "app");
CREATE INDEX "app_badges_enabled_evaluated_at_idx" ON "app_badges"("enabled", "evaluated_at");

ALTER TABLE "app_badges" ADD CONSTRAINT "app_badges_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
