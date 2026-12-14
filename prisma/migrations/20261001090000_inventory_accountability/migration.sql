-- SHIELD: inventory accountability. Each AI asset records a business owner,
-- its purpose and use case, and who decided its status, on what conditions
-- and until when. Existing rows get empty text and no decision, which is
-- what they had.

-- AlterTable
ALTER TABLE "ai_inventory_records" ADD COLUMN "business_owner" TEXT NOT NULL DEFAULT '',
ADD COLUMN "purpose" TEXT NOT NULL DEFAULT '',
ADD COLUMN "use_case" TEXT NOT NULL DEFAULT '',
ADD COLUMN "decided_by_user_id" TEXT,
ADD COLUMN "decided_at" TIMESTAMP(3),
ADD COLUMN "conditions" TEXT NOT NULL DEFAULT '',
ADD COLUMN "decision_expires_at" TIMESTAMP(3);
