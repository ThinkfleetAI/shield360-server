-- SHIELD: RASP environment defaults — one set of modes and IAST per environment
-- that apps follow, instead of setting each app by hand.
CREATE TABLE IF NOT EXISTS "rasp_environment_defaults" (
    "database_config_id" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'monitor',
    "attacks" JSONB NOT NULL DEFAULT '{}',
    "iast" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rasp_environment_defaults_pkey" PRIMARY KEY ("database_config_id")
);

-- New apps follow the defaults. Apps saved before this keep exactly what they
-- had (their own mode, attack modes and IAST) until someone switches them over.
ALTER TABLE "rasp_setting" ADD COLUMN IF NOT EXISTS "follow_defaults" BOOLEAN NOT NULL DEFAULT true;
UPDATE "rasp_setting" SET "follow_defaults" = false;
