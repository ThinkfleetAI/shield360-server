-- SHIELD: shield360.ai assessment leads — additive only.
-- Someone who asked for their assessment report by email. The answers are
-- never stored; rows are deleted after two years by the daily retention job.
CREATE TABLE "assessment_lead" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "company" TEXT,
    "role" TEXT,
    "score" INTEGER NOT NULL,
    "band" TEXT NOT NULL,
    "weakest" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "follow_up" BOOLEAN NOT NULL DEFAULT false,
    "follow_up_at" TIMESTAMP(3),
    "remind_at" TIMESTAMP(3),
    "reminded_at" TIMESTAMP(3),
    "report_sent_at" TIMESTAMP(3),
    "unsubscribed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assessment_lead_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "assessment_lead_email_idx" ON "assessment_lead"("email");
CREATE INDEX "assessment_lead_remind_at_idx" ON "assessment_lead"("remind_at");
CREATE INDEX "assessment_lead_created_at_idx" ON "assessment_lead"("created_at");
