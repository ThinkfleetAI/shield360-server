-- SHIELD: multi-step synthetics — a monitor may be an ordered list of HTTP steps.
ALTER TABLE "uptime_monitors" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'http';
ALTER TABLE "uptime_monitors" ADD COLUMN "steps" JSONB;
ALTER TABLE "uptime_monitors" ADD COLUMN "secrets_encrypted" TEXT;
ALTER TABLE "uptime_checks" ADD COLUMN "steps" JSONB;

-- SHIELD: trace funnels — saved funnels of an environment.
CREATE TABLE "trace_funnels" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "shared" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "trace_funnels_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "trace_funnels_database_config_id_idx" ON "trace_funnels"("database_config_id");

ALTER TABLE "trace_funnels" ADD CONSTRAINT "trace_funnels_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
