-- SHIELD: virtual patching — Metasploit Framework module data per CVE ("exploit module available").
ALTER TABLE "known_cve_signals" ADD COLUMN "msf_modules" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "known_cve_signals" ADD COLUMN "msf_best_rank" INTEGER;
ALTER TABLE "known_cve_signals" ADD COLUMN "msf_no_login" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "known_cve_signals" ADD COLUMN "msf_latest" TIMESTAMP(3);
ALTER TABLE "known_cve_signals" ADD COLUMN "msf_names" TEXT[] DEFAULT ARRAY[]::TEXT[];
