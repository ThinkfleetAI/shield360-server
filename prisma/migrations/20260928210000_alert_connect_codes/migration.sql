-- SHIELD: single-use codes that link a Microsoft Teams team to an
-- organisation. Only a hash of each code is stored; each lasts 15 minutes.

-- CreateTable
CREATE TABLE "alert_connect_codes" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "created_by_user_id" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "alert_connect_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "alert_connect_codes_code_hash_key" ON "alert_connect_codes"("code_hash");

-- CreateIndex
CREATE INDEX "alert_connect_codes_organisation_id_idx" ON "alert_connect_codes"("organisation_id");

-- AddForeignKey
ALTER TABLE "alert_connect_codes" ADD CONSTRAINT "alert_connect_codes_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
