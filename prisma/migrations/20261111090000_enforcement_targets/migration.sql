-- SHIELD: policy targeting. The enforcement policy for one directory group
-- (synced over SCIM) or one named person: the keys it sets on top of the
-- organisation's policy and the environment's overrides. A person's own
-- target wins over their groups; several groups resolve to the strictest.
-- Nothing changes for anyone until an administrator adds a target.

-- CreateTable
CREATE TABLE "enforcement_target" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "target_key" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "overrides" TEXT NOT NULL DEFAULT '{}',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "enforcement_target_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "enforcement_target_organisation_id_kind_target_key_key" ON "enforcement_target"("organisation_id", "kind", "target_key");

-- AddForeignKey
ALTER TABLE "enforcement_target" ADD CONSTRAINT "enforcement_target_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
