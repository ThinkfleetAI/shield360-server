-- SHIELD: log retention. How many days the trace and log tables (otel_traces,
-- otel_traces_trace_id_ts, otel_logs) keep rows, per organisation, and an
-- environment's shorter period. Null keeps the deployment's minimal default
-- (730 hours) and follows the organisation, so no existing environment
-- changes. The ClickHouse TTL is changed by the application when it is set.

-- AlterTable
ALTER TABLE "data_retention_policy" ADD COLUMN     "log_retention_days" INTEGER;

-- AlterTable
ALTER TABLE "data_retention_override" ADD COLUMN     "log_retention_days" INTEGER;
