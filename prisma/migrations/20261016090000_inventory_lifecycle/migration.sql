-- SHIELD: inventory lifecycle. Each AI inventory asset's observation baseline
-- (identity = asset key, comparator = a fingerprint of the asset type's
-- material attributes), a compact daily snapshot per database config with the
-- delta to the previous one, and the organisation's vanish grace period and
-- history retention. No people, machine names or usage are stored: sources are
-- evidence source ids and devices are collector device ids.

-- CreateTable
CREATE TABLE "ai_inventory_observations" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_type" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "baseline_fingerprint" TEXT NOT NULL,
    "baseline_attributes" JSONB NOT NULL DEFAULT '{}',
    "current_fingerprint" TEXT NOT NULL,
    "current_attributes" JSONB NOT NULL DEFAULT '{}',
    "sources" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "devices" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "first_observed_at" TIMESTAMP(3) NOT NULL,
    "last_observed_at" TIMESTAMP(3) NOT NULL,
    "changed_at" TIMESTAMP(3),
    "vanished_at" TIMESTAMP(3),
    "accepted_at" TIMESTAMP(3),
    "accepted_by_user_id" TEXT,
    "retired_at" TIMESTAMP(3),
    "retired_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_inventory_observations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_inventory_snapshots" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "assets" JSONB NOT NULL DEFAULT '[]',
    "asset_count" INTEGER NOT NULL DEFAULT 0,
    "baseline" BOOLEAN NOT NULL DEFAULT false,
    "added" INTEGER NOT NULL DEFAULT 0,
    "changed" INTEGER NOT NULL DEFAULT 0,
    "removed" INTEGER NOT NULL DEFAULT 0,
    "state_changes" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_inventory_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_inventory_changes" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "asset_key" TEXT NOT NULL,
    "asset_type" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "from_state" TEXT,
    "to_state" TEXT,
    "from_fingerprint" TEXT,
    "to_fingerprint" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_inventory_changes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_inventory_lifecycle_settings" (
    "organisation_id" TEXT NOT NULL,
    "vanish_grace_days" INTEGER NOT NULL DEFAULT 7,
    "history_retention_days" INTEGER NOT NULL DEFAULT 400,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_inventory_lifecycle_settings_pkey" PRIMARY KEY ("organisation_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_inventory_observations_database_config_id_asset_key_key" ON "ai_inventory_observations"("database_config_id", "asset_key");

-- CreateIndex
CREATE INDEX "ai_inventory_observations_database_config_id_state_idx" ON "ai_inventory_observations"("database_config_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "ai_inventory_snapshots_database_config_id_day_key" ON "ai_inventory_snapshots"("database_config_id", "day");

-- CreateIndex
CREATE INDEX "ai_inventory_snapshots_day_idx" ON "ai_inventory_snapshots"("day");

-- CreateIndex
CREATE INDEX "ai_inventory_changes_database_config_id_day_idx" ON "ai_inventory_changes"("database_config_id", "day");

-- CreateIndex
CREATE INDEX "ai_inventory_changes_database_config_id_asset_key_day_idx" ON "ai_inventory_changes"("database_config_id", "asset_key", "day");

-- CreateIndex
CREATE INDEX "ai_inventory_changes_day_idx" ON "ai_inventory_changes"("day");

-- AddForeignKey
ALTER TABLE "ai_inventory_observations" ADD CONSTRAINT "ai_inventory_observations_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_inventory_snapshots" ADD CONSTRAINT "ai_inventory_snapshots_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_inventory_changes" ADD CONSTRAINT "ai_inventory_changes_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_inventory_lifecycle_settings" ADD CONSTRAINT "ai_inventory_lifecycle_settings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
