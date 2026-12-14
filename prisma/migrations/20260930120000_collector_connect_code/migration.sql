-- One-time codes that connect a browser extension installed by hand (from the
-- Chrome Web Store) to an environment. Stored as SHA-256 hashes.

-- CreateTable
CREATE TABLE "collector_connect_code" (
    "id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "device_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collector_connect_code_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "collector_connect_code_code_hash_key" ON "collector_connect_code"("code_hash");

-- CreateIndex
CREATE INDEX "collector_connect_code_database_config_id_idx" ON "collector_connect_code"("database_config_id");

-- AddForeignKey
ALTER TABLE "collector_connect_code" ADD CONSTRAINT "collector_connect_code_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
