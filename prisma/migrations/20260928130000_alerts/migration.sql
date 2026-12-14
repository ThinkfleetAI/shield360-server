-- Alerts and notifications: channels (where alerts go), rules (what to watch),
-- events (each alert and its history) and the delivery queue.
--
-- Channel secrets (webhook URLs, routing keys, signing secrets) are stored
-- encrypted by the application; the database never sees them in the clear.

-- CreateTable
CREATE TABLE "alert_channels" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB NOT NULL DEFAULT '{}',
    "secret" TEXT,
    "secret_hint" TEXT,
    "last_tested_at" TIMESTAMP(3),
    "last_test_ok" BOOLEAN,
    "last_test_error" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "alert_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_rules" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "severity" TEXT NOT NULL DEFAULT 'warning',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "channel_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cooldown_minutes" INTEGER NOT NULL DEFAULT 60,
    "quiet_hours" JSONB,
    "last_evaluated_at" TIMESTAMP(3),
    "last_value" DOUBLE PRECISION,
    "last_error" TEXT,
    "last_notified_at" TIMESTAMP(3),
    "state" JSONB NOT NULL DEFAULT '{}',
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "alert_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_events" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT,
    "database_config_id" TEXT,
    "rule_id" TEXT,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "link" TEXT,
    "dedupe_key" TEXT NOT NULL,
    "open_key" TEXT,
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'firing',
    "value" DOUBLE PRECISION,
    "occurrences" INTEGER NOT NULL DEFAULT 1,
    "notifications" INTEGER NOT NULL DEFAULT 0,
    "fired_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "acknowledged_at" TIMESTAMP(3),
    "acknowledged_by_user_id" TEXT,
    "acknowledged_by_email" TEXT,

    CONSTRAINT "alert_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "alert_deliveries" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "alert_event_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "rule_id" TEXT,
    "action" TEXT NOT NULL DEFAULT 'fire',
    "sequence" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMP(3),
    "response_status" INTEGER,
    "last_error" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alert_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "alert_channels_organisation_id_idx" ON "alert_channels"("organisation_id");

-- CreateIndex
CREATE INDEX "alert_rules_organisation_id_project_id_idx" ON "alert_rules"("organisation_id", "project_id");

-- CreateIndex
CREATE INDEX "alert_rules_enabled_type_idx" ON "alert_rules"("enabled", "type");

-- CreateIndex
CREATE INDEX "alert_events_organisation_id_project_id_fired_at_idx" ON "alert_events"("organisation_id", "project_id", "fired_at");

-- CreateIndex
CREATE INDEX "alert_events_organisation_id_status_idx" ON "alert_events"("organisation_id", "status");

-- CreateIndex
CREATE INDEX "alert_events_rule_id_status_idx" ON "alert_events"("rule_id", "status");

-- CreateIndex
CREATE INDEX "alert_events_fired_at_idx" ON "alert_events"("fired_at");

-- CreateIndex
CREATE UNIQUE INDEX "alert_events_organisation_id_open_key_key" ON "alert_events"("organisation_id", "open_key");

-- CreateIndex
CREATE INDEX "alert_deliveries_status_next_attempt_at_idx" ON "alert_deliveries"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "alert_deliveries_organisation_id_created_at_idx" ON "alert_deliveries"("organisation_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "alert_deliveries_alert_event_id_channel_id_action_sequence_key" ON "alert_deliveries"("alert_event_id", "channel_id", "action", "sequence");

-- AddForeignKey
ALTER TABLE "alert_channels" ADD CONSTRAINT "alert_channels_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_events" ADD CONSTRAINT "alert_events_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_deliveries" ADD CONSTRAINT "alert_deliveries_alert_event_id_fkey" FOREIGN KEY ("alert_event_id") REFERENCES "alert_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "alert_deliveries" ADD CONSTRAINT "alert_deliveries_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The roles Shield360 ships gain the new permissions. System roles are stored
-- once and do not follow the catalog on their own, so the grant is written
-- here: everyone who reads reports may read alerts; administrators manage them
-- (owners hold "*" already).
UPDATE "roles"
SET "permissions" = array_append("permissions", 'alerts.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('alerts.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'alerts.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" = 'admin'
  AND NOT ('alerts.manage' = ANY("permissions"));
