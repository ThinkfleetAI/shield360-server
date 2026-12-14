-- SHIELD: agent mandates — a person's bounded authority for an agent to pay
-- on their behalf, and each payment made under it.

CREATE TABLE "agent_mandate" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "grantor_user_id" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "per_payment_minor" INTEGER NOT NULL,
    "total_minor" INTEGER NOT NULL,
    "used_minor" INTEGER NOT NULL DEFAULT 0,
    "approval_above_minor" INTEGER,
    "counterparties" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_mandate_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "agent_mandate_payment" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "mandate_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "counterparty" TEXT NOT NULL,
    "reference" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "decision_id" TEXT,
    "approver_user_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "proof_expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_mandate_payment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "agent_mandate_database_config_id_agent_id_idx" ON "agent_mandate"("database_config_id", "agent_id");
CREATE INDEX "agent_mandate_payment_database_config_id_mandate_id_created_at_idx" ON "agent_mandate_payment"("database_config_id", "mandate_id", "created_at");
CREATE INDEX "agent_mandate_payment_database_config_id_status_idx" ON "agent_mandate_payment"("database_config_id", "status");

ALTER TABLE "agent_mandate" ADD CONSTRAINT "agent_mandate_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "agent_identity"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "agent_mandate_payment" ADD CONSTRAINT "agent_mandate_payment_mandate_id_fkey" FOREIGN KEY ("mandate_id") REFERENCES "agent_mandate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
