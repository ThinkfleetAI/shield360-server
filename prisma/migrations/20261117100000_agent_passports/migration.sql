-- SHIELD: agent passports — each passport issued to an agent for one
-- receiver, kept until it expires for the public verify route.

CREATE TABLE "agent_passport" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "agent_id" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "decision_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_passport_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "agent_passport_database_config_id_agent_id_idx" ON "agent_passport"("database_config_id", "agent_id");
CREATE INDEX "agent_passport_expires_at_idx" ON "agent_passport"("expires_at");
