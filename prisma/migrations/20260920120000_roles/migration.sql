-- Roles: a named set of permissions a member can be given.
--
-- System roles (organisation_id null) ship with Shield360 and belong to every
-- organisation; an organisation may also define its own, which is what an
-- enterprise needs. Memberships keep their old owner/admin/member name, and
-- the resolver falls back to the system role of that name, so this migration
-- changes nobody's access.
CREATE TABLE "roles" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "roles_organisation_id_key_key" ON "roles"("organisation_id", "key");
CREATE INDEX "roles_organisation_id_idx" ON "roles"("organisation_id");

ALTER TABLE "organisation_users" ADD COLUMN "role_id" TEXT;

ALTER TABLE "organisation_users"
    ADD CONSTRAINT "organisation_users_role_id_fkey"
    FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
