-- SHIELD: deception (sdk/rasp/README.md "Deception"): each app's decoy paths,
-- sent in the signed config's `deception` block. `{}` is off.
ALTER TABLE "rasp_setting" ADD COLUMN IF NOT EXISTS "deception" JSONB NOT NULL DEFAULT '{}';
