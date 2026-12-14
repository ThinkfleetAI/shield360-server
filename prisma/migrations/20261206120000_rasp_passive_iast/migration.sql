-- SHIELD: passive IAST (sdk/rasp/README.md "Passive IAST"): the signed config's
-- switch per app, and the status a team sets on each reported vulnerability.
ALTER TABLE "rasp_setting" ADD COLUMN IF NOT EXISTS "iast" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "rasp_vulnerability_status" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "note" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "rasp_vulnerability_status_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "rasp_vulnerability_status_database_config_id_fingerprint_key" ON "rasp_vulnerability_status"("database_config_id", "fingerprint");
