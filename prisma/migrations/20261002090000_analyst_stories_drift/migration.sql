-- The AI analyst's story pass and behaviour drift: the story pass's settings
-- per organisation, and the per-environment pattern weights that readers'
-- feedback on stories adjusts.

-- AlterTable
ALTER TABLE "analyst_settings" ADD COLUMN "story_window_hours" INTEGER NOT NULL DEFAULT 24;
ALTER TABLE "analyst_settings" ADD COLUMN "story_top_n" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "analyst_settings" ADD COLUMN "story_score_floor" DOUBLE PRECISION NOT NULL DEFAULT 8;

-- CreateTable
CREATE TABLE "analyst_pattern_weights" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "pattern" TEXT NOT NULL,
    "useful" INTEGER NOT NULL DEFAULT 0,
    "noise" INTEGER NOT NULL DEFAULT 0,
    "weight" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "analyst_pattern_weights_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "analyst_pattern_weights_database_config_id_pattern_key" ON "analyst_pattern_weights"("database_config_id", "pattern");

-- AddForeignKey
ALTER TABLE "analyst_pattern_weights" ADD CONSTRAINT "analyst_pattern_weights_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
