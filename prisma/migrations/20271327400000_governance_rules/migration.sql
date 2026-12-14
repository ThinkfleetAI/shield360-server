-- CreateTable: AI governance rules for cost and usage governance.
CREATE TABLE "governance_rule" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_value" TEXT NOT NULL,
    "entity_label" TEXT,
    "action" TEXT NOT NULL DEFAULT 'block',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB NOT NULL DEFAULT '{}',
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "governance_rule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "governance_rule_organisation_id_idx" ON "governance_rule"("organisation_id");
CREATE INDEX "governance_rule_type_idx" ON "governance_rule"("type");
CREATE INDEX "governance_rule_entity_type_entity_value_idx" ON "governance_rule"("entity_type", "entity_value");

-- AddForeignKey
ALTER TABLE "governance_rule" ADD CONSTRAINT "governance_rule_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
