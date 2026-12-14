-- SHIELD: central policy. One enforcement policy per organisation, with
-- per-environment overrides, edited in Compliance -> Policies.
--
-- Only the tables are made here. Each organisation's policy is made from its
-- existing collector_policy rows the first time anything reads it
-- (ensureOrganisationPolicy in lib/platform/collector/enforcement-store.ts):
-- the settings most of its environments share become the organisation's, and
-- every environment that differs gets exactly the overrides that keep its
-- enforcement as it was. collector_policy keeps its enforcement columns, now
-- written with each environment's effective policy, so older code reading
-- them directly still sees what applies.

-- CreateTable
CREATE TABLE "enforcement_policy" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "settings" TEXT NOT NULL DEFAULT '{}',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "enforcement_policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enforcement_policy_override" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "overrides" TEXT NOT NULL DEFAULT '{}',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "enforcement_policy_override_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "enforcement_policy_organisation_id_key" ON "enforcement_policy"("organisation_id");

-- CreateIndex
CREATE UNIQUE INDEX "enforcement_policy_override_database_config_id_key" ON "enforcement_policy_override"("database_config_id");

-- AddForeignKey
ALTER TABLE "enforcement_policy" ADD CONSTRAINT "enforcement_policy_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enforcement_policy_override" ADD CONSTRAINT "enforcement_policy_override_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
