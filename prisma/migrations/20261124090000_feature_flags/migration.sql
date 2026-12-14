-- SHIELD: feature flags — each environment's flags (variations, targeting rules, rollouts) and every saved version of them.
-- CreateTable
CREATE TABLE "feature_flags" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL,
    "variations" JSONB NOT NULL,
    "off_variation" TEXT NOT NULL,
    "on" BOOLEAN NOT NULL DEFAULT false,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "fallthrough" JSONB NOT NULL,
    "salt" TEXT NOT NULL,
    "archived" BOOLEAN NOT NULL DEFAULT false,
    "app_name" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feature_flag_versions" (
    "id" TEXT NOT NULL,
    "flag_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "change" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "changed_by_user_id" TEXT,
    "comment" TEXT NOT NULL DEFAULT '',
    "approved_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feature_flag_versions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "feature_flags_database_config_id_archived_idx" ON "feature_flags"("database_config_id", "archived");

-- CreateIndex
CREATE UNIQUE INDEX "feature_flags_database_config_id_key_key" ON "feature_flags"("database_config_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "feature_flag_versions_flag_id_version_key" ON "feature_flag_versions"("flag_id", "version");

-- AddForeignKey
ALTER TABLE "feature_flags" ADD CONSTRAINT "feature_flags_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feature_flag_versions" ADD CONSTRAINT "feature_flag_versions_flag_id_fkey" FOREIGN KEY ("flag_id") REFERENCES "feature_flags"("id") ON DELETE CASCADE ON UPDATE CASCADE;

