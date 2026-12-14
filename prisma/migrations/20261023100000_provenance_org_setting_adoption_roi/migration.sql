-- SHIELD: activity provenance becomes an organisation setting, on by default
-- for organisations created from now on; and adoption & ROI assumptions.
-- Additive only.

-- CreateTable
CREATE TABLE "provenance_setting" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "enabled" BOOLEAN,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "provenance_setting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "provenance_setting_organisation_id_key" ON "provenance_setting"("organisation_id");

-- AddForeignKey
ALTER TABLE "provenance_setting" ADD CONSTRAINT "provenance_setting_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every organisation that exists now keeps what the deployment did for it:
-- `enabled` null means "as PROVENANCE_ENABLED says", until an administrator
-- chooses. Organisations created later have no row and record by default.
INSERT INTO "provenance_setting" ("id", "organisation_id", "enabled", "created_at", "updated_at")
SELECT 'prov_' || "id", "id", NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM "organisations"
ON CONFLICT ("organisation_id") DO NOTHING;

-- CreateTable
CREATE TABLE "adoption_roi_settings" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "minutes_per_action" JSONB NOT NULL DEFAULT '{}',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "adoption_roi_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "adoption_roi_settings_organisation_id_key" ON "adoption_roi_settings"("organisation_id");

-- AddForeignKey
ALTER TABLE "adoption_roi_settings" ADD CONSTRAINT "adoption_roi_settings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
