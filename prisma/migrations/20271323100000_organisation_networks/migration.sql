-- SHIELD: our networks — an organization's own named networks, shown as
-- "ours" on the live connection map. Safe to run twice.
CREATE TABLE IF NOT EXISTS "organisation_networks" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cidr" TEXT NOT NULL,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "organisation_networks_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "organisation_networks_organisation_id_cidr_key" ON "organisation_networks"("organisation_id", "cidr");
CREATE INDEX IF NOT EXISTS "organisation_networks_organisation_id_idx" ON "organisation_networks"("organisation_id");
