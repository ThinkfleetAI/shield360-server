-- SHIELD: enforcement coverage — each device's coding-agent hook state, as its
-- collector's heartbeat last reported it (vendor names only), and what the
-- "enforcement point silent" and "hooks removed" alerts last fired for.

-- AlterTable
ALTER TABLE "collector_device" ADD COLUMN     "coding_agents" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "coding_hooks" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "coding_hooks_ever" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "coding_hooks_reported_at" TIMESTAMP(3),
ADD COLUMN     "silent_alerted_for" TIMESTAMP(3),
ADD COLUMN     "hooks_alerted_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "collector_device_revoked_at_last_seen_at_idx" ON "collector_device"("revoked_at", "last_seen_at");
