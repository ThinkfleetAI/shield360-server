-- SHIELD: activity provenance — Data retention gains "Actions (tokenized)":
-- the exact command, tool call or action an agent took, stored with
-- credentials replaced by a type and a keyed fingerprint, personal data
-- masked and the length capped. Unlike the other categories it is on by
-- default, for every organisation, existing ones included: it carries no
-- prompt, response or credential. An environment's override may turn it off
-- (NULL follows the organisation).

-- AlterTable
ALTER TABLE "data_retention_policy" ADD COLUMN "store_actions" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "data_retention_override" ADD COLUMN "store_actions" BOOLEAN;
