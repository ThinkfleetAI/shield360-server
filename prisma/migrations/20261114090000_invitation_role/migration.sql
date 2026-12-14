-- SHIELD: invitations with a role: the role an invited person joins with (null: the organisation default).
ALTER TABLE "organisation_invited_users" ADD COLUMN "role_id" TEXT;
