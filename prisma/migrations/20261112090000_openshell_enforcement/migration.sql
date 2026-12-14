-- SHIELD: OpenShell enforcement. Whether an environment's enforcement policy,
-- translated to an NVIDIA OpenShell sandbox policy, is delivered by its
-- collectors (openshell_target), and what each collector last applied to each
-- OpenShell gateway (openshell_delivery). Nothing is delivered until an
-- administrator turns a target on.

-- CreateTable
CREATE TABLE "openshell_target" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "delivery" TEXT NOT NULL DEFAULT 'sandboxes',
    "sandboxes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "gateway" TEXT NOT NULL DEFAULT '',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "openshell_target_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "openshell_delivery" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "hostname" TEXT NOT NULL DEFAULT '',
    "gateway" TEXT NOT NULL DEFAULT '',
    "mode" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "policy_hash" TEXT NOT NULL DEFAULT '',
    "translator_version" TEXT NOT NULL DEFAULT '',
    "organisation_version" INTEGER,
    "environment_version" INTEGER,
    "sandboxes" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT NOT NULL DEFAULT '',
    "openshell_version" TEXT NOT NULL DEFAULT '',
    "applied_at" TIMESTAMP(3),
    "reported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "openshell_delivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "openshell_target_database_config_id_key" ON "openshell_target"("database_config_id");

-- CreateIndex
CREATE UNIQUE INDEX "openshell_delivery_device_id_gateway_key" ON "openshell_delivery"("device_id", "gateway");

-- CreateIndex
CREATE INDEX "openshell_delivery_database_config_id_reported_at_idx" ON "openshell_delivery"("database_config_id", "reported_at");

-- AddForeignKey
ALTER TABLE "openshell_target" ADD CONSTRAINT "openshell_target_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "openshell_delivery" ADD CONSTRAINT "openshell_delivery_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "openshell_delivery" ADD CONSTRAINT "openshell_delivery_device_id_fkey" FOREIGN KEY ("device_id") REFERENCES "collector_device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
