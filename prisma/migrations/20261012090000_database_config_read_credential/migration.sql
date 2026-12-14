-- SHIELD: the SELECT-only ClickHouse login of a platform-provisioned tenant.
-- One row per database config the platform provisioned; the password is
-- enc:v1 ciphertext (utils/crypto.ts). Created at provisioning and backfilled
-- for existing tenants by the ClickHouse migrate step.

-- CreateTable
CREATE TABLE "database_config_read_credential" (
    "database_config_id" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password_encrypted" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "database_config_read_credential_pkey" PRIMARY KEY ("database_config_id")
);

-- AddForeignKey
ALTER TABLE "database_config_read_credential" ADD CONSTRAINT "database_config_read_credential_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
