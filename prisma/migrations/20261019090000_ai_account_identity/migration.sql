-- SHIELD: AI account identity. Which account each AI tool on a machine is
-- signed in to (a company Team or Enterprise seat, or a personal Claude Max,
-- ChatGPT Plus or Cursor Pro), per environment, person, machine and tool, and
-- the organisation's settings for it. Never a token or a key. An account's
-- email is kept as the settings allow: company-domain emails in full while
-- capture is on, any other email masked with a keyed hash unless an
-- administrator opts in; a full personal email is encrypted and shown only
-- through an audited reveal.

-- CreateTable
CREATE TABLE "ai_account_settings" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "capture_emails" BOOLEAN NOT NULL DEFAULT true,
    "store_personal_emails" BOOLEAN NOT NULL DEFAULT false,
    "anthropic_org_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "chatgpt_workspace_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cursor_team_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "email_domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "email_hash_key" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_account_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_account_identity" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "collector_id" TEXT NOT NULL DEFAULT '',
    "user_name" TEXT NOT NULL,
    "host_name" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "account_key" TEXT NOT NULL,
    "auth_mode" TEXT NOT NULL DEFAULT '',
    "plan_tier" TEXT NOT NULL DEFAULT '',
    "billing_type" TEXT NOT NULL DEFAULT '',
    "vendor_org_id" TEXT NOT NULL DEFAULT '',
    "vendor_org_name" TEXT NOT NULL DEFAULT '',
    "identifier_kind" TEXT NOT NULL DEFAULT '',
    "email_domain" TEXT NOT NULL DEFAULT '',
    "identifier_masked" TEXT NOT NULL DEFAULT '',
    "identifier_hash" TEXT NOT NULL DEFAULT '',
    "identifier_full" TEXT,
    "identifier_stored" TEXT NOT NULL DEFAULT 'none',
    "key_hint_hashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "account_kind" TEXT NOT NULL DEFAULT 'unknown',
    "kind_reason" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT '',
    "reader_version" INTEGER NOT NULL DEFAULT 0,
    "malformed" BOOLEAN NOT NULL DEFAULT false,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "alerted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_account_identity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ai_account_settings_organisation_id_key" ON "ai_account_settings"("organisation_id");

-- CreateIndex
CREATE UNIQUE INDEX "ai_account_identity_reading_key" ON "ai_account_identity"("database_config_id", "user_name", "host_name", "tool", "account_key");

-- CreateIndex
CREATE INDEX "ai_account_identity_config_kind_idx" ON "ai_account_identity"("database_config_id", "account_kind");

-- CreateIndex
CREATE INDEX "ai_account_identity_config_hash_idx" ON "ai_account_identity"("database_config_id", "identifier_hash");

-- AddForeignKey
ALTER TABLE "ai_account_settings" ADD CONSTRAINT "ai_account_settings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_account_identity" ADD CONSTRAINT "ai_account_identity_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: managing the approved organisations and the email setting, and
-- revealing a personal account's full email, are granted to administrators
-- and compliance officers (owners hold "*"). Every reveal is audited.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'ai_accounts.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('ai_accounts.manage' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'ai_accounts.reveal'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('ai_accounts.reveal' = ANY("permissions"));
