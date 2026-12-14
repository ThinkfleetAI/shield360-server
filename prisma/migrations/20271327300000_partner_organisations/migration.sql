-- AlterTable: add MSP partner fields to organisations
ALTER TABLE "organisations" ADD COLUMN "is_partner" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "organisations" ADD COLUMN "partner_organisation_id" TEXT;
ALTER TABLE "organisations" ADD COLUMN "partner_suspended_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "organisations_partner_organisation_id_idx" ON "organisations"("partner_organisation_id");

-- AddForeignKey
ALTER TABLE "organisations" ADD CONSTRAINT "organisations_partner_organisation_id_fkey" FOREIGN KEY ("partner_organisation_id") REFERENCES "organisations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
