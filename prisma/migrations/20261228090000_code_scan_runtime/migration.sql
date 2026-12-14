-- SHIELD: where a running image runs (`shield360 scan --cluster`): the
-- cluster, its workloads and pods, and the nodes. Null for every other scan.
ALTER TABLE "code_scans" ADD COLUMN IF NOT EXISTS "runtime" JSONB;
