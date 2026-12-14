-- Sequence policies: rules over the order of an agent's actions, per database
-- config. Built-in policies keep only their switch and mode here (the rule
-- itself ships in sequence.json); an organisation's own policies keep their
-- rule and test fixtures. Violations are recorded in ClickHouse.

-- CreateTable
CREATE TABLE "sequence_policy" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "builtin" BOOLEAN NOT NULL DEFAULT false,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "severity" TEXT NOT NULL DEFAULT 'warning',
    "source" TEXT NOT NULL DEFAULT '',
    "fixtures" JSONB NOT NULL DEFAULT '[]',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "mode" TEXT NOT NULL DEFAULT 'warn',
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sequence_policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sequence_policy_settings" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "allowed_domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sequence_policy_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sequence_policy_database_config_id_key_key" ON "sequence_policy"("database_config_id", "key");

-- CreateIndex
CREATE INDEX "sequence_policy_project_id_idx" ON "sequence_policy"("project_id");

-- CreateIndex
CREATE UNIQUE INDEX "sequence_policy_settings_database_config_id_key" ON "sequence_policy_settings"("database_config_id");

-- AddForeignKey
ALTER TABLE "sequence_policy" ADD CONSTRAINT "sequence_policy_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sequence_policy" ADD CONSTRAINT "sequence_policy_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sequence_policy_settings" ADD CONSTRAINT "sequence_policy_settings_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The roles Shield360 ships gain the new permissions. System roles are stored
-- once and do not follow the catalog on their own, so the grant is written
-- here: everyone who reads the compliance reports may read policies and their
-- violations; administrators manage them (owners hold "*" already).
UPDATE "roles"
SET "permissions" = array_append("permissions", 'policies.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('policies.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'policies.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" = 'admin'
  AND NOT ('policies.manage' = ANY("permissions"));
