-- SHIELD: evidence packages. One row per package generated for an environment:
-- the framework and period it covers, the SHA-256 of its manifest, the signing
-- key's id (null when unsigned) and who generated it. Never the contents.

-- CreateTable
CREATE TABLE "evidence_package" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "organisation_id" TEXT,
    "framework" TEXT NOT NULL,
    "period_from" DATE NOT NULL,
    "period_to" DATE NOT NULL,
    "manifest_sha256" TEXT NOT NULL,
    "signed" BOOLEAN NOT NULL DEFAULT false,
    "signer_key_id" TEXT,
    "file_count" INTEGER NOT NULL DEFAULT 0,
    "generated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "evidence_package_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "evidence_package_config_created_idx" ON "evidence_package"("database_config_id", "created_at");

-- CreateIndex
CREATE INDEX "evidence_package_manifest_sha256_idx" ON "evidence_package"("manifest_sha256");

-- AddForeignKey
ALTER TABLE "evidence_package" ADD CONSTRAINT "evidence_package_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- SHIELD: the permission to generate evidence packages, granted the way the
-- Statement of Applicability's was: administrators and compliance officers
-- (owners hold "*"). The Auditor role's grants come from the catalog; its
-- stored row is created on first use like every system role.
UPDATE "roles"
SET "permissions" = array_append("permissions", 'compliance.evidence.export'), "updated_at" = CURRENT_TIMESTAMP
WHERE "is_system" = true
  AND "organisation_id" IS NULL
  AND "key" IN ('admin', 'compliance')
  AND NOT ('compliance.evidence.export' = ANY("permissions"));

-- SHIELD: auditor access. An Auditor's membership (role "auditor") names the one
-- environment it may read and when it ends; the invitation carries both until
-- it is accepted. Null on every other membership and invitation.

-- AlterTable
ALTER TABLE "organisation_users" ADD COLUMN "access_expires_at" TIMESTAMP(3),
ADD COLUMN "scope_database_config_id" TEXT,
ADD COLUMN "access_expiry_recorded_at" TIMESTAMP(3),
ADD COLUMN "access_last_recorded_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "organisation_invited_users" ADD COLUMN "role" TEXT NOT NULL DEFAULT 'member',
ADD COLUMN "access_expires_at" TIMESTAMP(3),
ADD COLUMN "scope_database_config_id" TEXT;
