-- SHIELD: virtual patching — the dynamic CVE protection feed. Platform-level
-- signed feed documents; the newest that verifies is merged over the bundled
-- virtual-patch catalog (lib/security/patch-feed).
CREATE TABLE "patch_feed_versions" (
    "id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "published_at" TIMESTAMP(3) NOT NULL,
    "document" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "patch_feed_versions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "patch_feed_versions_version_key" ON "patch_feed_versions"("version");

CREATE INDEX "patch_feed_versions_published_at_idx" ON "patch_feed_versions"("published_at");
