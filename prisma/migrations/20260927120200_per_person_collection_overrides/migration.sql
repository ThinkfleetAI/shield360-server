-- Coding-agent content capture becomes an organisation setting. "full" keeps
-- what machines already send when nothing has been chosen.
ALTER TABLE "collector_policy" ADD COLUMN "content_capture" TEXT NOT NULL DEFAULT 'full';

-- Per-person narrowing: a person's collection may be lowered below the
-- organisation's policy, never raised above it. Null follows the organisation.
CREATE TABLE "collection_override" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "person_key" TEXT NOT NULL,
    "person_name" TEXT NOT NULL,
    "browsing_level" TEXT,
    "network_level" TEXT,
    "content_capture" TEXT,
    "updated_by_user_id" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "collection_override_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "collection_override_database_config_id_person_key_key" ON "collection_override"("database_config_id", "person_key");

ALTER TABLE "collection_override" ADD CONSTRAINT "collection_override_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
