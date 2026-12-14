-- CreateTable
CREATE TABLE "portal_sso_configs" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "protocol" TEXT NOT NULL DEFAULT 'saml',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "enforced" BOOLEAN NOT NULL DEFAULT false,
    "break_glass_user_id" TEXT,
    "jit_provisioning" BOOLEAN NOT NULL DEFAULT false,
    "saml_idp_entity_id" TEXT,
    "saml_idp_sso_url" TEXT,
    "saml_idp_certificates" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "saml_email_attribute" TEXT NOT NULL DEFAULT 'email',
    "saml_name_attribute" TEXT NOT NULL DEFAULT 'name',
    "oidc_issuer" TEXT,
    "oidc_client_id" TEXT,
    "oidc_client_secret" TEXT,
    "oidc_scopes" TEXT NOT NULL DEFAULT 'openid email profile',
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "portal_sso_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_sso_domains" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "verification_token" TEXT NOT NULL,
    "verified_at" TIMESTAMP(3),
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_sso_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_sso_requests" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "protocol" TEXT NOT NULL,
    "binding_hash" TEXT NOT NULL,
    "value" TEXT,
    "nonce" TEXT,
    "code_verifier" TEXT,
    "return_to" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_sso_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "portal_sso_assertions" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "assertion_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "portal_sso_assertions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "portal_sso_configs_customer_id_key" ON "portal_sso_configs"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "portal_sso_domains_domain_key" ON "portal_sso_domains"("domain");

-- CreateIndex
CREATE INDEX "portal_sso_domains_customer_id_idx" ON "portal_sso_domains"("customer_id");

-- CreateIndex
CREATE INDEX "portal_sso_requests_expires_at_idx" ON "portal_sso_requests"("expires_at");

-- CreateIndex
CREATE INDEX "portal_sso_assertions_expires_at_idx" ON "portal_sso_assertions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "portal_sso_assertions_customer_id_assertion_id_key" ON "portal_sso_assertions"("customer_id", "assertion_id");

-- AddForeignKey
ALTER TABLE "portal_sso_configs" ADD CONSTRAINT "portal_sso_configs_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "portal_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_sso_domains" ADD CONSTRAINT "portal_sso_domains_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "portal_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_sso_requests" ADD CONSTRAINT "portal_sso_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "portal_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "portal_sso_assertions" ADD CONSTRAINT "portal_sso_assertions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "portal_customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

