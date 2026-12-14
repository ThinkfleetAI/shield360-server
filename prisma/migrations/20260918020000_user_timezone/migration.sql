-- The zone a person reads times in. Null follows their browser.
ALTER TABLE "users" ADD COLUMN "timezone" TEXT;
