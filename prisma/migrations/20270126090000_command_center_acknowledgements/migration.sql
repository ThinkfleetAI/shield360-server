-- SHIELD: business command centers — spend spikes marked as expected. A new
-- table only; nothing existing changes. Safe to run twice.

CREATE TABLE IF NOT EXISTS "command_center_acknowledgements" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "item_key" TEXT NOT NULL,
    "period_key" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "command_center_acknowledgements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "command_center_ack_config_kind_item_period_key" ON "command_center_acknowledgements"("database_config_id", "kind", "item_key", "period_key");
CREATE INDEX IF NOT EXISTS "command_center_acknowledgements_organisation_id_idx" ON "command_center_acknowledgements"("organisation_id");
