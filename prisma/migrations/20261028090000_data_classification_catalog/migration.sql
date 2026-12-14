-- SHIELD: data classification catalog. Additive only: one new table with a
-- foreign key to organisation (cascade). Nothing existing is altered, and no
-- row is read or written by this migration. Owners, sensitivity levels and
-- descriptions people set for data classes and sensitive-data kinds; never a
-- value of the data.

-- CreateTable
CREATE TABLE "data_classification" (
    "id" TEXT NOT NULL,
    "organisation_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "owner" TEXT NOT NULL DEFAULT '',
    "sensitivity" TEXT,
    "description" TEXT NOT NULL DEFAULT '',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_classification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "data_classification_organisation_id_key_key" ON "data_classification"("organisation_id", "key");

-- AddForeignKey
ALTER TABLE "data_classification" ADD CONSTRAINT "data_classification_organisation_id_fkey" FOREIGN KEY ("organisation_id") REFERENCES "organisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
