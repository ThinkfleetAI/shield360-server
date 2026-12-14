-- SHIELD: product modules. Shield360 is sold as four modules (Developer,
-- Finance, Compliance, Security) on one platform.
--
--   organisation_module_grants  modules an organisation holds outside its
--                               subscription (grandfathered, or granted by a
--                               platform administrator for a sales-led deal)
--   organisation_plans.add_ons  the Base316 add-on subscriptions (module SKUs)
--   platform_license_addons     self-hosted add-on licences that stack onto
--                               the base licence
--
-- Nothing changes on deploy: every organisation that exists now is given all
-- four modules (source "grandfathered"), and every existing licence names no
-- modules, which grants them all.

-- CreateTable
CREATE TABLE "organisation_module_grants" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "seats" INTEGER,
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "note" TEXT,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organisation_module_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organisation_module_grants_organisation_id_module_source_key" ON "organisation_module_grants"("organisation_id", "module", "source");

-- CreateIndex
CREATE INDEX "organisation_module_grants_organisation_id_idx" ON "organisation_module_grants"("organisation_id");

-- AddForeignKey
ALTER TABLE "organisation_module_grants" ADD CONSTRAINT "organisation_module_grants_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "organisation_plans" ADD COLUMN "add_ons" JSONB;

-- CreateTable
CREATE TABLE "platform_license_addons" (
    "license_id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "uploaded_by_user_id" TEXT,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_license_addons_pkey" PRIMARY KEY ("license_id")
);

-- Backfill: grandfather every existing organisation into every module. The id
-- is derived from the organisation and module, so a re-run inserts nothing.
INSERT INTO "organisation_module_grants" ("id", "organisation_id", "module", "source", "note", "created_at", "updated_at")
SELECT
    'gf_' || md5(o."id" || ':' || m."module"),
    o."id",
    m."module",
    'grandfathered',
    'Held every module when product modules launched.',
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "organisations" o
CROSS JOIN (VALUES ('developer'), ('finance'), ('compliance'), ('security')) AS m("module")
ON CONFLICT DO NOTHING;
