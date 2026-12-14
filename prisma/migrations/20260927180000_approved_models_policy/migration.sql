-- SHIELD: which AI providers and models the organisation has approved, per
-- database config. Absent rows mean the check is off.

-- CreateTable
CREATE TABLE "approved_models_policy" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "providers" TEXT NOT NULL DEFAULT '[]',
    "models" TEXT NOT NULL DEFAULT '[]',
    "updated_by_user_id" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "approved_models_policy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "approved_models_policy_database_config_id_key" ON "approved_models_policy"("database_config_id");

-- AddForeignKey
ALTER TABLE "approved_models_policy" ADD CONSTRAINT "approved_models_policy_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
