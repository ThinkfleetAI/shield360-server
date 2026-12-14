-- SHIELD: customer portal — the machine collector limit on entitlements (null:
-- no limit), and access requests from the public sign-in page.

-- AlterTable
ALTER TABLE "portal_entitlements" ADD COLUMN     "max_collectors" INTEGER;

-- CreateTable
CREATE TABLE "portal_access_requests" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "message" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "customer_id" TEXT,
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_ip" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "portal_access_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "portal_access_requests_status_created_at_idx" ON "portal_access_requests"("status", "created_at");

-- CreateIndex
CREATE INDEX "portal_access_requests_email_idx" ON "portal_access_requests"("email");

