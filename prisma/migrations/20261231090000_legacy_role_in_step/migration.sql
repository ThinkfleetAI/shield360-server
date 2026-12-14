-- SHIELD: the old membership role name ("owner", "admin", "member") still
-- decides inviting, removing members, organization settings and SSO
-- break-glass. Giving somebody a role other than the system Owner, Admin or
-- Member left that name as it was, so an Administrator moved to Viewer or to
-- an organization's own role kept administering the organization (security
-- assessment 2026-11, follow-up). assignRole now keeps the name in step; this
-- puts existing rows in step the same way: a membership named "admin" whose
-- role is not the system Admin becomes "member". Owners are left alone, and
-- so is a membership with no role id (its name is its role). Safe to run
-- twice.
UPDATE "organisation_users" AS ou
SET "role" = 'member'
WHERE ou."role" = 'admin'
  AND ou."role_id" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "roles" r
    WHERE r."id" = ou."role_id" AND r."is_system" = TRUE AND r."key" = 'admin'
  );
