-- SHIELD: Shield360 for Microsoft 365. Sign-ins from the Office add-in (a
-- token's SHA-256, never the token) and reports that an AI content check got
-- a claim wrong (labels and codes, never the text).

-- CreateTable
CREATE TABLE "office_addin_session" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "host" TEXT NOT NULL DEFAULT 'unknown',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "office_addin_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_check_report" (
    "id" TEXT NOT NULL,
    "database_config_id" TEXT NOT NULL,
    "reporter_user_id" TEXT NOT NULL,
    "source_type" TEXT NOT NULL DEFAULT 'answer_report',
    "surface" TEXT NOT NULL DEFAULT 'office_addin',
    "host" TEXT NOT NULL DEFAULT 'unknown',
    "basis" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "expected_verdict" TEXT NOT NULL,
    "reason_code" TEXT NOT NULL,
    "source_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "provider" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_check_report_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "office_addin_session_token_hash_key" ON "office_addin_session"("token_hash");

-- CreateIndex
CREATE INDEX "office_addin_session_user_config_idx" ON "office_addin_session"("user_id", "database_config_id");

-- CreateIndex
CREATE INDEX "content_check_report_config_status_idx" ON "content_check_report"("database_config_id", "source_type", "status", "created_at");

-- AddForeignKey
ALTER TABLE "office_addin_session" ADD CONSTRAINT "office_addin_session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "office_addin_session" ADD CONSTRAINT "office_addin_session_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_check_report" ADD CONSTRAINT "content_check_report_database_config_id_fkey" FOREIGN KEY ("database_config_id") REFERENCES "databaseconfig"("id") ON DELETE CASCADE ON UPDATE CASCADE;
