-- SHIELD: licensing — signed licence revocation lists.

-- CreateTable: the newest list a self-hosted install has (upload or online refresh).
CREATE TABLE "platform_license_revocations" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "token" TEXT,
    "sequence" BIGINT,
    "source" TEXT,
    "updated_by_user_id" TEXT,
    "updated_at" TIMESTAMP(3),
    "refreshed_at" TIMESTAMP(3),
    "refresh_error" TEXT,

    CONSTRAINT "platform_license_revocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable: the SaaS's current signed list (GET /api/licenses/revocations).
CREATE TABLE "license_revocation_lists" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "token" TEXT NOT NULL,
    "sequence" BIGINT NOT NULL,
    "revoked_count" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "license_revocation_lists_pkey" PRIMARY KEY ("id")
);
