-- How an organisation admits people: which role they get, and whether signing
-- in through its identity provider is enough to be admitted at all.
ALTER TABLE "organisations" ADD COLUMN "default_role_id" TEXT;
ALTER TABLE "organisations" ADD COLUMN "member_provisioning" TEXT NOT NULL DEFAULT 'manual';
