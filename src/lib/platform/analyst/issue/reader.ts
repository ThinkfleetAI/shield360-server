import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import type { Plan } from "./queries";

// SHIELD: Investigate an issue — every ClickHouse read a turn makes, through
// the platform's one gateway (dataCollector, which tags the caller and reads
// as the environment's SELECT-only login) or the trace reader's scoped read.
// Each read stops after QUERY_SECONDS on the server, and a turn has a budget
// of reads (ISSUE_LIMITS.maxReads): past it a read throws ReadBudgetSpent and
// the tool says so, so one question can never load the small prod cluster
// with more than that.

export const QUERY_SECONDS = 10;
const SETTINGS = { max_execution_time: QUERY_SECONDS } as const;

type Row = Record<string, unknown>;

export class ReadBudgetSpent extends Error {
	constructor() {
		super("READ_BUDGET_SPENT");
	}
}

export type IssueReader = {
	/** otel_logs and otel_metrics_* of the environment. */
	tables(q: Plan): Promise<Row[]>;
	/** The environment's trace table (`__TRACES__` in the SQL). */
	traces(q: Plan): Promise<Row[]>;
	/** Counts a read made elsewhere (CloudWatch) against the same budget. */
	charge(): void;
	readonly used: number;
	readonly budget: number;
};

export type ReaderDeps = {
	tables?: (databaseConfigId: string, q: Plan) => Promise<Row[]>;
	traces?: (databaseConfigId: string, q: Plan) => Promise<Row[]>;
};

async function liveTables(databaseConfigId: string, q: Plan): Promise<Row[]> {
	const { dataCollector } = await import("@/lib/platform/common");
	const { data, err } = await dataCollector({ query: q.sql, query_params: q.params, clickhouse_settings: SETTINGS }, "query", databaseConfigId);
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error("READ_FAILED");
	}
	return Array.isArray(data) ? (data as Row[]) : [];
}

async function liveTraces(databaseConfigId: string, q: Plan): Promise<Row[]> {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(databaseConfigId);
	const { data, err } = await queryScopedTracesSql(q.sql.replaceAll("__TRACES__", scope.table), scope, databaseConfigId, {
		query_params: q.params,
		clickhouse_settings: SETTINGS,
	});
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error("READ_FAILED");
	}
	return Array.isArray(data) ? (data as Row[]) : [];
}

export function issueReader(databaseConfigId: string, budget: number, deps: ReaderDeps = {}): IssueReader {
	let used = 0;
	const take = () => {
		if (used >= budget) throw new ReadBudgetSpent();
		used += 1;
	};
	return {
		tables: async (q) => {
			take();
			return (deps.tables ?? liveTables)(databaseConfigId, q);
		},
		traces: async (q) => {
			take();
			return (deps.traces ?? liveTraces)(databaseConfigId, q);
		},
		charge: take,
		get used() {
			return used;
		},
		budget,
	};
}
