-- The key a tenant signs AI code provenance attestations with. The private
-- half is stored encrypted; the public half is served for verification.
CREATE TABLE "attestation_key" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "key_id" TEXT NOT NULL,
    "public_key_pem" TEXT NOT NULL,
    "private_key_encrypted" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attestation_key_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "attestation_key_database_config_id_key" ON "attestation_key"("database_config_id");

-- SHIELD: the DatabaseConfig model is mapped to the "databaseconfig" table;
-- the quoted camel-case name matched nothing and failed the migration.
ALTER TABLE "attestation_key" ADD CONSTRAINT "attestation_key_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
