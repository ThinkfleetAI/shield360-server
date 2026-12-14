-- SHIELD: the organisation's own cloud AI endpoints, per environment, sent to
-- collectors in the AI catalog with their policy. Additive only.

-- CreateTable
CREATE TABLE "collector_ai_endpoints" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "hosts" TEXT NOT NULL DEFAULT '[]',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "collector_ai_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "collector_ai_endpoints_database_config_id_key" ON "collector_ai_endpoints"("database_config_id");

-- AddForeignKey
ALTER TABLE "collector_ai_endpoints" ADD CONSTRAINT "collector_ai_endpoints_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
