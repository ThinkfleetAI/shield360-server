import { SHIELD360_EVALUATION_COVERAGE_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import migrationHelper from "./migration-helper";

const MIGRATION_ID = "create-evaluation-coverage-table";

/**
 * SHIELD: in-flight evaluation — what became of each span an evaluation
 * applied to when its content was not stored: evaluated, skipped by the
 * sample, expired before evaluation, failed, or over the budget. Ids,
 * outcomes and reasons only; the content was never written anywhere.
 */
export default async function CreateEvaluationCoverageMigration(databaseConfigId?: string) {
	const queries = [
		`
      CREATE TABLE IF NOT EXISTS ${SHIELD360_EVALUATION_COVERAGE_TABLE_NAME} (
          created_at DateTime DEFAULT now(),
          span_id String,
          trace_id String,
          span_time String,
          service_name LowCardinality(String),
          outcome LowCardinality(String),
          reason LowCardinality(String)
      ) ENGINE = MergeTree()
      ORDER BY (created_at, span_id)
      TTL created_at + INTERVAL 400 DAY;
    `,
	];
	return migrationHelper({ clickhouseMigrationId: MIGRATION_ID, databaseConfigId, queries });
}
