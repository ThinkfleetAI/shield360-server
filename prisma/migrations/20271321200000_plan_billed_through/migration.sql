-- SHIELD: cloud marketplaces — who bills the organization's subscription: AWS, AZURE or GCP (a cloud marketplace), or null (Base316).
ALTER TABLE "organisation_plans" ADD COLUMN IF NOT EXISTS "billed_through" TEXT;
