-- SHIELD: Statement of Applicability. Per database config (environment), what
-- a person recorded about each framework control: whether it applies (and why
-- not), its owner, where its evidence is, its review cadence and last review.
-- A control without a row is undecided.

-- CreateTable
CREATE TABLE "control_applicability" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "framework" TEXT NOT NULL,
    "control_id" TEXT NOT NULL,
    "applicability" TEXT NOT NULL DEFAULT 'undecided',
    "justification" TEXT NOT NULL DEFAULT '',
    "owner" TEXT NOT NULL DEFAULT '',
    "evidence_ref" TEXT NOT NULL DEFAULT '',
    "review_cadence_days" INTEGER NOT NULL DEFAULT 365,
    "last_reviewed_at" TIMESTAMP(3),
    "reviewed_by" TEXT NOT NULL DEFAULT '',
    "review_recorded_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "control_applicability_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "control_applicability_config_framework_control_key" ON "control_applicability"("database_config_id", "framework", "control_id");

-- AddForeignKey
ALTER TABLE "control_applicability" ADD CONSTRAINT "control_applicability_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: the permission to maintain the Statement of Applicability, granted
-- the way the risk register's was: administrators and compliance officers
-- (owners hold "*"). Everyone who may read the controls sees the entries.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'compliance.soa.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('compliance.soa.manage' = ANY("permissions"));
