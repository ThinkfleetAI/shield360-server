-- SHIELD: security journey — dismissals, assignments and comments on recommendations.
CREATE TABLE IF NOT EXISTS "security_journey_items" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "recommendation_id" TEXT NOT NULL,
    "dismissed_at" TIMESTAMP(3),
    "dismissed_reason" TEXT,
    "dismissed_by_user_id" TEXT,
    "assignee_user_id" TEXT,
    "assigned_at" TIMESTAMP(3),
    "assigned_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "security_journey_items_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "security_journey_items_scope_key" ON "security_journey_items"("database_config_id", "recommendation_id");
CREATE INDEX IF NOT EXISTS "security_journey_items_org_idx" ON "security_journey_items"("organisation_id");

CREATE TABLE IF NOT EXISTS "security_journey_comments" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "recommendation_id" TEXT NOT NULL,
    "author_user_id" TEXT,
    "author_name" TEXT NOT NULL,
    "provider_key" TEXT,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "security_journey_comments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "security_journey_comments_item_idx" ON "security_journey_comments"("database_config_id", "recommendation_id", "created_at");
CREATE INDEX IF NOT EXISTS "security_journey_comments_org_idx" ON "security_journey_comments"("organisation_id");
