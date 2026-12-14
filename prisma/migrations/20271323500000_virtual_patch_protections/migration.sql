-- SHIELD: virtual patching — exposure matching. The protections the Known
-- CVEs screen switched on (one advisory, one app, one layer), so only those
-- are ever turned back off by it (lib/security/patch-feed/protect.ts).
CREATE TABLE "virtual_patch_protections" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "advisory" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "layer" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "previous" JSONB NOT NULL DEFAULT '{}',
    "enabled_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "retired_at" TIMESTAMP(3),
    "retired_reason" TEXT,

    CONSTRAINT "virtual_patch_protections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "virtual_patch_protections_scope_key" ON "virtual_patch_protections"("database_config_id", "advisory", "asset", "layer");

CREATE INDEX "virtual_patch_protections_active_idx" ON "virtual_patch_protections"("database_config_id", "retired_at");
