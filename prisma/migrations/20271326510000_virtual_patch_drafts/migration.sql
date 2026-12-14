-- SHIELD: virtual patching — patches drafted for one environment's advisory
-- and approved (or rejected) by a person as that environment's own patch
-- (lib/security/patch-feed/draft-store.ts). The pasted PoC is never stored.
CREATE TABLE "virtual_patch_drafts" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "advisory" TEXT NOT NULL,
    "cve" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "notes" TEXT NOT NULL DEFAULT '',
    "request_shaped" BOOLEAN NOT NULL DEFAULT false,
    "edge_pack" JSONB,
    "sdk_rule" JSONB,
    "tests" JSONB NOT NULL DEFAULT '{}',
    "error" TEXT,
    "model" TEXT NOT NULL,
    "raw_answer" TEXT NOT NULL DEFAULT '',
    "poc_provided" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMP(3),

    CONSTRAINT "virtual_patch_drafts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "virtual_patch_drafts_slug_key" ON "virtual_patch_drafts"("database_config_id", "slug");

CREATE INDEX "virtual_patch_drafts_status_idx" ON "virtual_patch_drafts"("database_config_id", "status");

CREATE INDEX "virtual_patch_drafts_advisory_idx" ON "virtual_patch_drafts"("database_config_id", "advisory");
