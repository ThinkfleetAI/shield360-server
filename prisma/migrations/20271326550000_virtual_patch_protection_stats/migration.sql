-- SHIELD: virtual patching — effectiveness. Per protection the Known CVEs
-- screen switched on and per UTC day: how many attempts were monitored and
-- blocked, and at Edge how many distinct clients made them
-- (lib/security/patch-feed/effectiveness.ts). Counts only.
CREATE TABLE "virtual_patch_protection_stats" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "protection_id" TEXT NOT NULL,
    "advisory" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "layer" TEXT NOT NULL,
    "basis" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "monitored" INTEGER NOT NULL DEFAULT 0,
    "blocked" INTEGER NOT NULL DEFAULT 0,
    "clients" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "virtual_patch_protection_stats_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "virtual_patch_protection_stats_day_key" ON "virtual_patch_protection_stats"("protection_id", "day");

CREATE INDEX "virtual_patch_protection_stats_scope_idx" ON "virtual_patch_protection_stats"("database_config_id", "day");
