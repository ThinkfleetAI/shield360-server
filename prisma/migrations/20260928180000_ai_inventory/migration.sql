-- The AI inventory: one register of every AI tool, model, agent, vendor and
-- key in use. What each asset is, who uses it and whether the approved list
-- covers it are computed from telemetry on every read; these tables hold only
-- what people decide about an asset (owner, risk, notes, review, status) and
-- when the new-asset scan last ran.

-- CreateTable
CREATE TABLE "ai_inventory_records" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "owner" TEXT NOT NULL DEFAULT '',
    "risk_rating" TEXT,
    "risk_rationale" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "reviewed_at" TIMESTAMP(3),
    "status_override" TEXT,
    "detected_at" TIMESTAMP(3),
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_inventory_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_inventory_scans" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "last_scan_at" TIMESTAMP(3) NOT NULL,
    "last_new_assets" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_inventory_scans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_inventory_records_database_config_id_idx" ON "ai_inventory_records"("database_config_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_inventory_records_database_config_id_asset_key_key" ON "ai_inventory_records"("database_config_id", "asset_key");

-- CreateIndex
CREATE UNIQUE INDEX "ai_inventory_scans_database_config_id_key" ON "ai_inventory_scans"("database_config_id");

-- AddForeignKey
ALTER TABLE "ai_inventory_records" ADD CONSTRAINT "ai_inventory_records_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_inventory_scans" ADD CONSTRAINT "ai_inventory_scans_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The roles Shield360 ships gain the new permissions. System roles are stored
-- once and do not follow the catalog on their own, so the grant is written
-- here: everyone who reads reports may read the inventory; administrators and
-- compliance officers maintain it (owners hold "*" already).
UPDATE "roles"
SET "permissions" = array_append("permissions", 'inventory.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('inventory.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'inventory.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('inventory.manage' = ANY("permissions"));
