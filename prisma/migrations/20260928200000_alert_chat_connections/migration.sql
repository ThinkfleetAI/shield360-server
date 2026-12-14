-- SHIELD: chat workspaces an organisation connected by signing in (Slack), so
-- alert channels post as the Shield360 app instead of through a webhook URL.

-- CreateTable
CREATE TABLE "alert_chat_connections" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "bot_user_id" TEXT,
    "secret" TEXT NOT NULL,
    "installed_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "alert_chat_connections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "alert_chat_connections_organisation_id_provider_external_id_key" ON "alert_chat_connections"("organisation_id", "provider", "external_id");

-- AddForeignKey
ALTER TABLE "alert_chat_connections" ADD CONSTRAINT "alert_chat_connections_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
