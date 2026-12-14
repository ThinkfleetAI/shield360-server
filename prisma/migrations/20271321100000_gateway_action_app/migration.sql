-- SHIELD: agents to apps — the app a gateway call came from, as the caller stated it (X-Shield360-App).
ALTER TABLE "gateway_action" ADD COLUMN IF NOT EXISTS "app_name" TEXT NOT NULL DEFAULT '';
