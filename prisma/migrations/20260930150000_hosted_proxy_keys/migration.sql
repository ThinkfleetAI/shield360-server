-- SHIELD: keys for the hosted AI proxy (proxy.shield360.ai). Each names the
-- environment (database config) its requests are enforced and recorded for.
-- Only the SHA-256 hash of the key is stored.

-- CreateTable
CREATE TABLE "proxy_key" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "proxy_key_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "proxy_key_key_hash_key" ON "proxy_key"("key_hash");

-- CreateIndex
CREATE INDEX "proxy_key_database_config_id_idx" ON "proxy_key"("database_config_id");

-- AddForeignKey
ALTER TABLE "proxy_key" ADD CONSTRAINT "proxy_key_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
