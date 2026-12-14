-- SHIELD: agent data gateway (Preview). Additive only: three new tables and
-- one foreign key from a new table to agent_identity. Nothing existing is
-- altered, and no row is read or written by this migration. The dictionary,
-- the authorization objects and the access records (field names and counts,
-- never row or filter values) for one environment.

-- CreateTable
CREATE TABLE "data_dictionary_table" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "table_name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "owner" TEXT NOT NULL DEFAULT '',
    "columns" JSONB NOT NULL DEFAULT '[]',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_dictionary_table_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_authorization" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "principal_type" TEXT NOT NULL DEFAULT 'agent',
    "agent_id" TEXT NOT NULL,
    "purposes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tables" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "clear_classes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "masked_classes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "denied_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "row_filter" JSONB,
    "max_rows" INTEGER NOT NULL DEFAULT 50,
    "aggregate_only" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_authorization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_access_record" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "principal_type" TEXT NOT NULL DEFAULT 'agent',
    "principal_id" TEXT NOT NULL,
    "principal_name" TEXT NOT NULL DEFAULT '',
    "channel" TEXT NOT NULL,
    "user_id" TEXT,
    "authorization_id" TEXT,
    "purpose" TEXT NOT NULL DEFAULT '',
    "table_name" TEXT NOT NULL DEFAULT '',
    "fields_clear" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fields_masked" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fields_denied" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "filter_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "aggregate" BOOLEAN NOT NULL DEFAULT false,
    "row_count" INTEGER NOT NULL DEFAULT 0,
    "outcome" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "duration_ms" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "data_access_record_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "data_dictionary_table_database_config_id_idx" ON "data_dictionary_table"("database_config_id");

-- CreateIndex
CREATE UNIQUE INDEX "data_dictionary_table_database_config_id_table_name_key" ON "data_dictionary_table"("database_config_id", "table_name");

-- CreateIndex
CREATE INDEX "data_authorization_database_config_id_agent_id_idx" ON "data_authorization"("database_config_id", "agent_id");

-- CreateIndex
CREATE UNIQUE INDEX "data_authorization_database_config_id_name_key" ON "data_authorization"("database_config_id", "name");

-- CreateIndex
CREATE INDEX "data_access_record_database_config_id_created_at_idx" ON "data_access_record"("database_config_id", "created_at");

-- AddForeignKey
ALTER TABLE "data_authorization" ADD CONSTRAINT "data_authorization_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_identity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

