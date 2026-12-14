-- SHIELD: application logs — bytes of log records an organisation's applications sent in the month. Measured only; null for months counted before it existed.
-- AlterTable
ALTER TABLE "usage_snapshots" ADD COLUMN     "log_bytes" BIGINT;
