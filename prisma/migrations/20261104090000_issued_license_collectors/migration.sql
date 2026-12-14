-- The machine collector limit an issued licence sets (null: no limit).
ALTER TABLE "issued_licenses" ADD COLUMN "collectors" INTEGER;
