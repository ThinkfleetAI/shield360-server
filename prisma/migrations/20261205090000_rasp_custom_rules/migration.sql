-- SHIELD: runtime protection: an environment's custom rules (sdk/rasp/README.md "Custom rules").
-- CreateTable
CREATE TABLE IF NOT EXISTS "rasp_custom_rule" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "rule_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "expression" TEXT NOT NULL,
    "action" TEXT NOT NULL DEFAULT 'monitor',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "apps" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "position" INTEGER NOT NULL DEFAULT 0,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rasp_custom_rule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "rasp_custom_rule_database_config_id_rule_id_key" ON "rasp_custom_rule"("database_config_id", "rule_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "rasp_custom_rule_database_config_id_position_idx" ON "rasp_custom_rule"("database_config_id", "position");
