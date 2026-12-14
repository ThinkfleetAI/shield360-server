-- SHIELD: eDiscovery — cases built on legal holds: members, linked holds,
-- recorded searches, review sets with tagged items (references to held
-- records only; the records stay in ClickHouse) and exports with their
-- hashes. Additive only.

-- AlterTable
ALTER TABLE "legal_holds" ADD COLUMN     "preserved_sources" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "ediscovery_case" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "matter" TEXT,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "custom_tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),
    "closed_by_user_id" TEXT,
    "close_reason" TEXT,

    CONSTRAINT "ediscovery_case_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ediscovery_case_member" (
    "id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'reviewer',
    "added_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ediscovery_case_member_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ediscovery_case_hold" (
    "id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "hold_id" TEXT NOT NULL,
    "linked_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ediscovery_case_hold_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ediscovery_search" (
    "id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "criteria" JSONB NOT NULL,
    "hit_count" INTEGER NOT NULL DEFAULT 0,
    "counts_by_source" JSONB NOT NULL DEFAULT '{}',
    "run_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ediscovery_search_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ediscovery_review_set" (
    "id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ediscovery_review_set_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ediscovery_review_item" (
    "id" TEXT NOT NULL,
    "review_set_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "hold_id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "record_key" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "search_id" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "note" TEXT,
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "added_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ediscovery_review_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ediscovery_export" (
    "id" TEXT NOT NULL,
    "review_set_id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "exported_by_user_id" TEXT NOT NULL,
    "exported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "item_count" INTEGER NOT NULL,
    "files" JSONB NOT NULL,
    "manifest_sha256" TEXT NOT NULL,
    "previous_manifest_sha256" TEXT,

    CONSTRAINT "ediscovery_export_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ediscovery_case_config_status_idx" ON "ediscovery_case"("database_config_id", "status");

-- CreateIndex
CREATE INDEX "ediscovery_case_org_idx" ON "ediscovery_case"("organisation_id");

-- CreateIndex
CREATE INDEX "ediscovery_case_member_org_user_idx" ON "ediscovery_case_member"("organisation_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "ediscovery_case_member_case_user_key" ON "ediscovery_case_member"("case_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "ediscovery_case_hold_hold_key" ON "ediscovery_case_hold"("hold_id");

-- CreateIndex
CREATE INDEX "ediscovery_case_hold_case_idx" ON "ediscovery_case_hold"("case_id");

-- CreateIndex
CREATE INDEX "ediscovery_case_hold_org_idx" ON "ediscovery_case_hold"("organisation_id");

-- CreateIndex
CREATE INDEX "ediscovery_search_case_created_idx" ON "ediscovery_search"("case_id", "created_at");

-- CreateIndex
CREATE INDEX "ediscovery_search_org_idx" ON "ediscovery_search"("organisation_id");

-- CreateIndex
CREATE INDEX "ediscovery_review_set_case_idx" ON "ediscovery_review_set"("case_id");

-- CreateIndex
CREATE INDEX "ediscovery_review_set_org_idx" ON "ediscovery_review_set"("organisation_id");

-- CreateIndex
CREATE INDEX "ediscovery_review_item_set_occurred_idx" ON "ediscovery_review_item"("review_set_id", "occurred_at");

-- CreateIndex
CREATE INDEX "ediscovery_review_item_org_idx" ON "ediscovery_review_item"("organisation_id");

-- CreateIndex
CREATE UNIQUE INDEX "ediscovery_review_item_set_record_key" ON "ediscovery_review_item"("review_set_id", "source", "record_key");

-- CreateIndex
CREATE INDEX "ediscovery_export_set_exported_idx" ON "ediscovery_export"("review_set_id", "exported_at");

-- CreateIndex
CREATE INDEX "ediscovery_export_org_idx" ON "ediscovery_export"("organisation_id");

-- AddForeignKey
ALTER TABLE "ediscovery_case" ADD CONSTRAINT "ediscovery_case_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ediscovery_case_member" ADD CONSTRAINT "ediscovery_case_member_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "ediscovery_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ediscovery_case_hold" ADD CONSTRAINT "ediscovery_case_hold_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "ediscovery_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ediscovery_search" ADD CONSTRAINT "ediscovery_search_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "ediscovery_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ediscovery_review_set" ADD CONSTRAINT "ediscovery_review_set_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "ediscovery_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ediscovery_review_item" ADD CONSTRAINT "ediscovery_review_item_review_set_id_fkey" FOREIGN KEY ("review_set_id") REFERENCES "ediscovery_review_set"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ediscovery_export" ADD CONSTRAINT "ediscovery_export_review_set_id_fkey" FOREIGN KEY ("review_set_id") REFERENCES "ediscovery_review_set"("id") ON DELETE CASCADE ON UPDATE CASCADE;

