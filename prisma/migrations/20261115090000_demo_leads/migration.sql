-- SHIELD: gated demo: people who asked to see Shield360, and their demo passes (hashed).
CREATE TABLE "demo_leads" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "team_size" TEXT,
    "source" TEXT,
    "pass_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consent_at" TIMESTAMP(3) NOT NULL,
    "visits" INTEGER NOT NULL DEFAULT 0,
    "first_visit_at" TIMESTAMP(3),
    "last_visit_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "demo_leads_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "demo_leads_pass_hash_key" ON "demo_leads"("pass_hash");
CREATE INDEX "demo_leads_email_idx" ON "demo_leads"("email");
CREATE INDEX "demo_leads_created_at_idx" ON "demo_leads"("created_at");
