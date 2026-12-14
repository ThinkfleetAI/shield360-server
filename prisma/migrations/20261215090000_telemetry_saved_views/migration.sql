-- SHIELD: saved views — named sets of explorer filters per environment.
CREATE TABLE IF NOT EXISTS "telemetry_saved_views" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "signal" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "telemetry_saved_views_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "telemetry_saved_views_database_config_id_signal_idx" ON "telemetry_saved_views"("database_config_id", "signal");

DO $$ BEGIN
    ALTER TABLE "telemetry_saved_views" ADD CONSTRAINT "telemetry_saved_views_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
