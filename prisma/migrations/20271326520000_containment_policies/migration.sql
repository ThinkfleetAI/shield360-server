-- SHIELD: virtual patching, OS layer — the controller's runtime containment
-- per host or workload of an environment (lib/security/os-layer/).
CREATE TABLE "containment_policies" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'off',
    "learn_until" TIMESTAMP(3),
    "learning_hours" INTEGER NOT NULL DEFAULT 24,
    "allow" JSONB NOT NULL DEFAULT '{}',
    "learned" JSONB NOT NULL DEFAULT '{}',
    "reported" JSONB NOT NULL DEFAULT '{}',
    "reported_at" TIMESTAMP(3),
    "enabled_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "containment_policies_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "containment_policies_scope_key" ON "containment_policies"("database_config_id", "target");

CREATE INDEX "containment_policies_mode_idx" ON "containment_policies"("database_config_id", "mode");
