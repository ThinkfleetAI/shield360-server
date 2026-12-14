-- Data retention: nothing sensitive is stored unless an organisation opts in.
--
-- One row per organisation (prompts and responses, tool content and code,
-- masked sensitive values and fingerprints, end users' free text: all off;
-- masking personal data in stored content: on), and per-environment rows that
-- may only store less. Every organisation that exists now gets an explicit
-- row with everything off: the old behaviour (content kept) was a default,
-- never a choice, so it is not carried over. notice_since marks the change for
-- the in-app notice that explains it.

-- CreateTable
CREATE TABLE "data_retention_policy" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "store_content" BOOLEAN NOT NULL DEFAULT false,
    "store_tool_content" BOOLEAN NOT NULL DEFAULT false,
    "store_sensitive_values" BOOLEAN NOT NULL DEFAULT false,
    "store_free_text" BOOLEAN NOT NULL DEFAULT false,
    "mask_pii" BOOLEAN NOT NULL DEFAULT true,
    "notice_since" TIMESTAMP(3),
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_retention_policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_retention_override" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "store_content" BOOLEAN,
    "store_tool_content" BOOLEAN,
    "store_sensitive_values" BOOLEAN,
    "store_free_text" BOOLEAN,
    "mask_pii" BOOLEAN,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_retention_override_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "data_retention_policy_organisation_id_key" ON "data_retention_policy"("organisation_id");

-- CreateIndex
CREATE UNIQUE INDEX "data_retention_override_database_config_id_key" ON "data_retention_override"("database_config_id");

-- AddForeignKey
ALTER TABLE "data_retention_policy" ADD CONSTRAINT "data_retention_policy_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_retention_override" ADD CONSTRAINT "data_retention_override_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Every existing organisation: everything off, masking on, and the notice shown.
INSERT INTO "data_retention_policy" ("id", "organisation_id", "store_content", "store_tool_content", "store_sensitive_values", "store_free_text", "mask_pii", "notice_since", "created_at", "updated_at")
SELECT 'drp_' || md5(o."id" || clock_timestamp()::text || random()::text), o."id", false, false, false, false, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "organisations" o
ON CONFLICT ("organisation_id") DO NOTHING;
