-- AlterTable
ALTER TABLE "organisation_users" ADD COLUMN     "provider_grant_id" TEXT;

-- AlterTable
ALTER TABLE "organisation_invited_users" ADD COLUMN     "provider_grant_id" TEXT;

-- AlterTable
ALTER TABLE "audit_events" ADD COLUMN     "on_behalf_of" TEXT;

-- CreateTable
CREATE TABLE "provider_grants" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "granted_by_user_id" TEXT,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "provider_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "managed_findings" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT,
    "provider_key" TEXT NOT NULL,
    "author_user_id" TEXT,
    "author_name" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "recommendation" TEXT,
    "refs" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'open',
    "status_note" TEXT,
    "status_changed_at" TIMESTAMP(3),
    "status_changed_by_user_id" TEXT,
    "external_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "managed_findings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "provider_grants_organisation_id_provider_key_idx" ON "provider_grants"("organisation_id", "provider_key");

-- CreateIndex
CREATE INDEX "managed_findings_organisation_id_status_created_at_idx" ON "managed_findings"("organisation_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "managed_findings_organisation_id_external_id_key" ON "managed_findings"("organisation_id", "external_id");

-- CreateIndex
CREATE INDEX "organisation_users_provider_grant_id_idx" ON "organisation_users"("provider_grant_id");

-- CreateIndex
CREATE INDEX "organisation_invited_users_provider_grant_id_idx" ON "organisation_invited_users"("provider_grant_id");

-- AddForeignKey
ALTER TABLE "organisation_users" ADD CONSTRAINT "organisation_users_provider_grant_id_fkey" FOREIGN KEY ("provider_grant_id") REFERENCES "provider_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organisation_invited_users" ADD CONSTRAINT "organisation_invited_users_provider_grant_id_fkey" FOREIGN KEY ("provider_grant_id") REFERENCES "provider_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_grants" ADD CONSTRAINT "provider_grants_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "managed_findings" ADD CONSTRAINT "managed_findings_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- SHIELD: managed services — the stored system roles get the grants the
-- catalog ships (src/lib/rbac/catalog.ts). The provider role's own row is
-- created with the catalog's grants the first time an organisation's roles
-- are listed. Owners hold "*".
UPDATE "roles"
SET "permissions" = array_append("permissions", 'managed_service.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin')
  AND NOT ('managed_service.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'managed_service.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin')
  AND NOT ('managed_service.manage' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'managed_findings.read'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst', 'member', 'viewer')
  AND NOT ('managed_findings.read' = ANY("permissions"));

UPDATE "roles"
SET "permissions" = array_append("permissions", 'managed_findings.manage'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance', 'analyst')
  AND NOT ('managed_findings.manage' = ANY("permissions"));
