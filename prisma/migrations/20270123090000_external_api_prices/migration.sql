-- SHIELD: external APIs — what one call to a paid third-party API host costs,
-- set per project by an admin. The External APIs page multiplies it by the
-- host's calls and labels the result an estimate.
CREATE TABLE IF NOT EXISTS "external_api_prices" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'call',
    "note" TEXT NOT NULL DEFAULT '',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "external_api_prices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "external_api_prices_project_host_key" ON "external_api_prices"("project_id", "host");
CREATE INDEX IF NOT EXISTS "external_api_prices_organisation_idx" ON "external_api_prices"("organisation_id");

ALTER TABLE "external_api_prices" ADD CONSTRAINT "external_api_prices_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "external_api_prices" ADD CONSTRAINT "external_api_prices_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
