-- SHIELD: generic protection — the CWE ids of each imported advisory, which
-- map it to an attack class the SDK or Edge already blocks
-- (lib/security/patch-feed/generic.ts). Rows written before this column
-- existed are stamped with the epoch as their import time; the import treats
-- them as not held and fetches them again (bounded per run), so their CWE ids
-- fill in without dropping what is held meanwhile.
ALTER TABLE "known_cve_advisories" ADD COLUMN "cwe" TEXT[] DEFAULT ARRAY[]::TEXT[];

UPDATE "known_cve_advisories" SET "imported_at" = '1970-01-01 00:00:00';
