-- SHIELD: AI intake — requests to use an AI tool, model, MCP server or agent,
-- or vendor, per database config (environment), and their decisions. Each
-- request keeps who asked (a user id), what, why, the kinds of data involved,
-- for whom, for how long, and the decision with its conditions and expiry.
-- Each step (who, when, from which status to which, the names of the fields
-- set) is a row in ai_intake_event; the free text stays on the request.

-- CreateTable
CREATE TABLE "ai_intake_request" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "requester_user_id" TEXT NOT NULL,
    "asset_type" TEXT NOT NULL,
    "asset_key" TEXT,
    "name" TEXT NOT NULL,
    "vendor" TEXT NOT NULL DEFAULT '',
    "purpose" TEXT NOT NULL DEFAULT '',
    "use_case" TEXT NOT NULL DEFAULT '',
    "data_categories" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "users" TEXT NOT NULL DEFAULT '',
    "justification" TEXT NOT NULL DEFAULT '',
    "requested_days" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'submitted',
    "info_question" TEXT NOT NULL DEFAULT '',
    "info_answer" TEXT NOT NULL DEFAULT '',
    "risk_rating" TEXT,
    "owner" TEXT NOT NULL DEFAULT '',
    "conditions" TEXT NOT NULL DEFAULT '',
    "decision_expires_at" TIMESTAMP(3),
    "rejection_reason" TEXT NOT NULL DEFAULT '',
    "reviewer_user_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "effects" JSONB,
    "risk_id" TEXT,
    "expiring_alerted_for" TIMESTAMP(3),
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_intake_request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_intake_event" (
    "id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "changed" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "actor_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_intake_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_intake_request_config_status_idx" ON "ai_intake_request"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "ai_intake_request_config_requester_idx" ON "ai_intake_request"("database_config_id", "requester_user_id");

-- CreateIndex
CREATE INDEX "ai_intake_request_status_expiry_idx" ON "ai_intake_request"("status", "decision_expires_at");

-- CreateIndex
CREATE INDEX "ai_intake_event_request_created_idx" ON "ai_intake_event"("request_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_intake_event_config_created_idx" ON "ai_intake_event"("database_config_id", "created_at");

-- AddForeignKey
ALTER TABLE "ai_intake_request" ADD CONSTRAINT "ai_intake_request_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_intake_event" ADD CONSTRAINT "ai_intake_event_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "ai_intake_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_intake_event" ADD CONSTRAINT "ai_intake_event_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: who may review AI requests: administrators and compliance officers
-- (owners hold "*"), granted the way the findings' permission was.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'intake.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('intake.manage' = ANY("permissions"));

-- SHIELD: every member role may ask for an AI tool and read its own requests.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'intake.submit'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('intake.submit' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'intake.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('intake.read' = ANY("permissions"));
