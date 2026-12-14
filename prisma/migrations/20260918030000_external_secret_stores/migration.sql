-- Customer secrets stores that vault entries can reference instead of holding a value.
CREATE TABLE "external_secret_store" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "credentials" TEXT,
    "created_by_user_id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "external_secret_store_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "external_secret_store_database_config_id_name_key" ON "external_secret_store"("database_config_id", "name");
CREATE INDEX "external_secret_store_database_config_id_idx" ON "external_secret_store"("database_config_id");
