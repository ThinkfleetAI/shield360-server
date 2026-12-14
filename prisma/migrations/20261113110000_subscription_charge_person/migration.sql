-- SHIELD: who a subscription charge (extra usage) was for, so it appears on
-- that person's and their machines' cost views instead of only the project's.
ALTER TABLE "subscription_charge" ADD COLUMN "user_name" TEXT;
