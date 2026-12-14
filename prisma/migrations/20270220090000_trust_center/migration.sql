-- SHIELD: trust center: Shield360's own public trust page — compliance statuses, policy publication and access requests.
CREATE TABLE "trust_compliance_statuses" (
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trust_compliance_statuses_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "trust_policy_states" (
    "slug" TEXT NOT NULL,
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "access" TEXT NOT NULL DEFAULT 'request',
    "approved_at" TIMESTAMP(3),
    "approved_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trust_policy_states_pkey" PRIMARY KEY ("slug")
);

CREATE TABLE "trust_access_requests" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "policies" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "nda_accepted_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trust_access_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "trust_access_requests_status_created_at_idx" ON "trust_access_requests"("status", "created_at");
CREATE INDEX "trust_access_requests_created_at_idx" ON "trust_access_requests"("created_at");
