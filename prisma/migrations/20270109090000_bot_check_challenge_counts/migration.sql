-- SHIELD: Shield360 Bot Check — challenges issued per site and UTC hour, for
-- the completion rate on the analytics tab. A new table; nothing existing
-- changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "bot_check_challenge_counts" (
    "site_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "hour" TIMESTAMP(3) NOT NULL,
    "issued" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "bot_check_challenge_counts_pkey" PRIMARY KEY ("site_id", "hour")
);

CREATE INDEX IF NOT EXISTS "bot_check_challenge_counts_database_config_id_hour_idx" ON "bot_check_challenge_counts"("database_config_id", "hour");

DO $$ BEGIN
    ALTER TABLE "bot_check_challenge_counts" ADD CONSTRAINT "bot_check_challenge_counts_site_id_fkey" FOREIGN KEY ("site_id") REFERENCES "bot_check_sites"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
