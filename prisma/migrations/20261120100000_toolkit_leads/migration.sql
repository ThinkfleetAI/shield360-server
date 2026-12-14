-- SHIELD: compliance toolkit: people who downloaded the NAIC or ISO/IEC 42001 toolkit from shield360.ai.
CREATE TABLE "toolkit_leads" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "kits" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "source" TEXT,
    "consent_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "toolkit_leads_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "toolkit_leads_email_idx" ON "toolkit_leads"("email");
CREATE INDEX "toolkit_leads_created_at_idx" ON "toolkit_leads"("created_at");
