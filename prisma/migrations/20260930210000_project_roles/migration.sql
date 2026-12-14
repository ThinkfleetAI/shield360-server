-- SHIELD: project roles. A member may hold a different role in each project
-- of their organisation. Null (every existing row) inherits the organisation
-- role, so nobody's access changes until somebody is given a project role.

-- AlterTable
ALTER TABLE "project_users" ADD COLUMN "role_id" TEXT;

-- CreateIndex
CREATE INDEX "project_users_role_id_idx" ON "project_users"("role_id");

-- AddForeignKey
ALTER TABLE "project_users"
    ADD CONSTRAINT "project_users_role_id_fkey"
    FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;
