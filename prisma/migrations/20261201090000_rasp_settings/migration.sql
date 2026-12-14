-- SHIELD: runtime protection (RASP) — per-app settings in an environment, fetched by the SDKs as a signed config.
-- CreateTable
CREATE TABLE "rasp_setting" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "app" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "kill_switch" BOOLEAN NOT NULL DEFAULT false,
    "snippets" BOOLEAN NOT NULL DEFAULT false,
    "mode" TEXT NOT NULL DEFAULT 'monitor',
    "attacks" JSONB NOT NULL DEFAULT '{}',
    "allow_commands" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allow_hosts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allow_file_roots" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rasp_setting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "rasp_setting_database_config_id_app_key" ON "rasp_setting"("database_config_id", "app");

