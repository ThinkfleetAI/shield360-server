-- Store API keys as hashes for new keys. Existing plaintext rows are upgraded
-- lazily by the application when they are used or listed, so this migration
-- does not need pgcrypto or access to key material.
ALTER TABLE "APIKeys" ADD COLUMN "api_key_hash" TEXT;
ALTER TABLE "APIKeys" ADD COLUMN "api_key_preview" TEXT;
ALTER TABLE "APIKeys" ADD COLUMN "last_used_at" TIMESTAMP(3);

CREATE UNIQUE INDEX "APIKeys_api_key_hash_key" ON "APIKeys"("api_key_hash");
