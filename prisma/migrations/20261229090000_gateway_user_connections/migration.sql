-- SHIELD: per-person OAuth — each person's own account at a tool resource
-- whose auth is "user_oauth". Tokens are stored encrypted by the application.
-- A new table only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "gateway_user_connection" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "access_token" TEXT NOT NULL,
    "refresh_token" TEXT,
    "expires_at" TIMESTAMP(3),
    "scope" TEXT NOT NULL DEFAULT '',
    "account" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gateway_user_connection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "gateway_user_connection_resource_id_user_id_key" ON "gateway_user_connection"("resource_id", "user_id");
CREATE INDEX IF NOT EXISTS "gateway_user_connection_database_config_id_idx" ON "gateway_user_connection"("database_config_id");
CREATE INDEX IF NOT EXISTS "gateway_user_connection_user_id_idx" ON "gateway_user_connection"("user_id");
