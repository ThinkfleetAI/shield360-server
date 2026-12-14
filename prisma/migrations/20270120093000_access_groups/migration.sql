-- SHIELD: workspaces — access groups: people given workspaces together, by
-- hand or through a SCIM group. Two new tables; nothing existing changes.
-- Safe to run twice.
CREATE TABLE IF NOT EXISTS "access_groups" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "workspaces" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "directory_groups" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "access_groups_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "access_groups_organisation_id_name_key" ON "access_groups"("organisation_id", "name");
CREATE INDEX IF NOT EXISTS "access_groups_organisation_id_idx" ON "access_groups"("organisation_id");

CREATE TABLE IF NOT EXISTS "access_group_members" (
    "group_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "added_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "access_group_members_pkey" PRIMARY KEY ("group_id", "user_id")
);
CREATE INDEX IF NOT EXISTS "access_group_members_user_id_idx" ON "access_group_members"("user_id");

DO $$ BEGIN
    ALTER TABLE "access_groups" ADD CONSTRAINT "access_groups_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "access_group_members" ADD CONSTRAINT "access_group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "access_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
