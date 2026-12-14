-- Licensing for self-hosted deployments: the licence uploaded through the UI,
-- and when the platform first ran without one (the first-install grace).

-- CreateTable
CREATE TABLE "platform_license" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "token" TEXT NOT NULL,
    "license_id" TEXT NOT NULL,
    "uploaded_by_user_id" TEXT,
    "uploaded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_license_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platform_state" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "first_started_without_license_at" TIMESTAMP(3),
    "first_licensed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_state_pkey" PRIMARY KEY ("id")
);
