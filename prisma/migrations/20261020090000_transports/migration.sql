-- SHIELD: transports — approved, audited releases of AI artifacts (Prompt Hub
-- prompts, the approved-model list, the enforcement-policy overrides) between
-- the environments of a project, with rollback. Additive only: three new
-- tables and new permissions on the shipped roles. No existing row is read or
-- changed, and nothing runs on existing data: an environment behaves exactly
-- as before until a transport is released into it.

-- CreateTable
CREATE TABLE "transport" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "source_database_config_id" TEXT NOT NULL,
    "target_database_config_id" TEXT NOT NULL,
    "source_environment" TEXT NOT NULL,
    "target_environment" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "items" JSONB NOT NULL,
    "requester_user_id" TEXT NOT NULL,
    "approver_user_id" TEXT,
    "decision_reason" TEXT NOT NULL DEFAULT '',
    "rollback_reason" TEXT NOT NULL DEFAULT '',
    "released_by_user_id" TEXT,
    "rolled_back_by_user_id" TEXT,
    "submitted_at" TIMESTAMP(3),
    "decided_at" TIMESTAMP(3),
    "released_at" TIMESTAMP(3),
    "rolled_back_at" TIMESTAMP(3),
    "release_log" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transport_event" (
    "id" TEXT NOT NULL,
    "transport_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transport_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prompt_environment_pin" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "prompt_name" TEXT NOT NULL,
    "prompt_id" TEXT NOT NULL DEFAULT '',
    "version" TEXT NOT NULL,
    "transport_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "prompt_environment_pin_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "transport_project_number_key" ON "transport"("project_id", "number");

-- CreateIndex
CREATE INDEX "transport_org_project_status_idx" ON "transport"("organisation_id", "project_id", "status");

-- CreateIndex
CREATE INDEX "transport_target_status_idx" ON "transport"("target_database_config_id", "status");

-- CreateIndex
CREATE INDEX "transport_source_idx" ON "transport"("source_database_config_id");

-- CreateIndex
CREATE INDEX "transport_event_transport_created_idx" ON "transport_event"("transport_id", "created_at");

-- CreateIndex
CREATE INDEX "transport_event_org_created_idx" ON "transport_event"("organisation_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "prompt_environment_pin_config_name_key" ON "prompt_environment_pin"("database_config_id", "prompt_name");

-- CreateIndex
CREATE INDEX "prompt_environment_pin_config_prompt_idx" ON "prompt_environment_pin"("database_config_id", "prompt_id");

-- AddForeignKey
ALTER TABLE "transport" ADD CONSTRAINT "transport_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport" ADD CONSTRAINT "transport_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transport_event" ADD CONSTRAINT "transport_event_transport_id_fkey" FOREIGN KEY ("transport_id") REFERENCES "transport"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prompt_environment_pin" ADD CONSTRAINT "prompt_environment_pin_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: who may approve, reject, release and roll back transports:
-- administrators and compliance officers (owners hold "*"), granted the way
-- the AI intake permission was.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'transports.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('transports.manage' = ANY("permissions"));

-- SHIELD: who may put a transport together and submit it: the roles that
-- build prompts and policies.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'transports.request'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'analyst')
  AND NOT ('transports.request' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'transports.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('transports.read' = ANY("permissions"));
