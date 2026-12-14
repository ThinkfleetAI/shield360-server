-- SHIELD: sensitive-value reveal — kinds of personal data an organization keeps for audited reveal. Empty: every kind masked.
ALTER TABLE "data_retention_policy" ADD COLUMN IF NOT EXISTS "keep_kinds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
