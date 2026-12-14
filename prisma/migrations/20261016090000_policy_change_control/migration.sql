-- SHIELD: change control for policy and detection-rule changes.
--
-- policy_change_control: per organisation, whether a change needs a second
-- person's approval, whether a comment is asked for, and a change freeze
-- (window, reason, exception users). No row: changes apply at once, as
-- before.
--
-- pending_policy_change: a change waiting for approval. The payload is the
-- exact text applied on approval; base_hash is the hash of the live config
-- it was made against, so a change made against an older config is marked
-- stale rather than applied over newer work. The diff is for people and has
-- sensitive values masked.
--
-- enforcement_policy_version: every applied version of the organisation's
-- enforcement policy and of each environment's overrides, for history and
-- revert. detection_rule_versions gains the change comment and approver.

-- AlterTable
ALTER TABLE "detection_rule_versions" ADD COLUMN     "approved_by_user_id" TEXT,
ADD COLUMN     "comment" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "policy_change_control" (
    "organisation_id" TEXT NOT NULL,
    "require_approval" BOOLEAN NOT NULL DEFAULT false,
    "comment_mode" TEXT NOT NULL DEFAULT 'off',
    "freeze_enabled" BOOLEAN NOT NULL DEFAULT false,
    "freeze_starts_at" TIMESTAMP(3),
    "freeze_ends_at" TIMESTAMP(3),
    "freeze_reason" TEXT NOT NULL DEFAULT '',
    "freeze_exception_user_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "policy_change_control_pkey" PRIMARY KEY ("organisation_id")
);

-- CreateTable
CREATE TABLE "pending_policy_change" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT,
    "database_config_id" TEXT,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "revert_of_version" INTEGER,
    "title" TEXT NOT NULL DEFAULT '',
    "payload" TEXT NOT NULL,
    "payload_hash" TEXT NOT NULL,
    "base_hash" TEXT NOT NULL,
    "diff" JSONB NOT NULL DEFAULT '[]',
    "author_user_id" TEXT NOT NULL,
    "comment" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "decision_comment" TEXT NOT NULL DEFAULT '',
    "applied_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pending_policy_change_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enforcement_policy_version" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "scope_key" TEXT NOT NULL,
    "database_config_id" TEXT,
    "version" INTEGER NOT NULL,
    "settings" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "change" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'direct',
    "comment" TEXT NOT NULL DEFAULT '',
    "changed_by_user_id" TEXT,
    "approved_by_user_id" TEXT,
    "pending_change_id" TEXT,
    "reverted_from_version" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enforcement_policy_version_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pending_policy_change_organisation_id_status_created_at_idx" ON "pending_policy_change"("organisation_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "pending_policy_change_organisation_id_target_type_target_id_idx" ON "pending_policy_change"("organisation_id", "target_type", "target_id");

-- CreateIndex
CREATE INDEX "enforcement_policy_version_organisation_id_scope_key_create_idx" ON "enforcement_policy_version"("organisation_id", "scope_key", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "enforcement_policy_version_organisation_id_scope_key_versio_key" ON "enforcement_policy_version"("organisation_id", "scope_key", "version");

-- AddForeignKey
ALTER TABLE "policy_change_control" ADD CONSTRAINT "policy_change_control_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_policy_change" ADD CONSTRAINT "pending_policy_change_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enforcement_policy_version" ADD CONSTRAINT "enforcement_policy_version_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

