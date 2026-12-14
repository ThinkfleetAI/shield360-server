// SHIELD: behavior engine — the shape of one tenant's ClickHouse access and
// how its failures are told apart. Kept free of the connection stack so the
// run (and its tests) can use it without loading it; the live implementation
// is clickhouse.ts.

type Row = Record<string, unknown>;

export class BudgetExceeded extends Error {
	constructor() {
		super("behavior query budget exceeded");
		this.name = "BudgetExceeded";
	}
}

/** A ClickHouse error that means "too much work": skip this tenant, try next run. */
export function isOverload(err: unknown): boolean {
	const text = err instanceof Error ? err.message : String(err ?? "");
	return err instanceof BudgetExceeded || /^overload:|TOO_MANY_ROWS|TOO_MANY_BYTES|TIMEOUT_EXCEEDED|Timeout exceeded|MEMORY_LIMIT_EXCEEDED|QUOTA_EXCEEDED|TOO_MANY_SIMULTANEOUS|limit for/i.test(text);
}

/**
 * A raw table (otel_traces, otel_logs) that is not there. For the engine's
 * own tables a missing table is simply empty; for raw data it means "unknown",
 * never "silent", so those reads ask for it to be thrown.
 */
export class MissingTable extends Error {
	constructor() {
		super("table missing");
		this.name = "MissingTable";
	}
}

export type ReadOptions = { missingTable?: "empty" | "throw" };

export type TenantIO = {
	/** A read of the tenant's own database (traces, logs, the engine's tables). */
	read(query: string, params?: Record<string, unknown>, options?: ReadOptions): Promise<Row[]>;
	/** A read of a collector table: must carry this tenant's predicate. */
	readCollector(query: string, params?: Record<string, unknown>, options?: ReadOptions): Promise<Row[]>;
	/** "missing" when the table is not there (the migration has not run); other failures throw. */
	insert(table: string, rows: Row[]): Promise<"ok" | "missing">;
	/** Reads made so far. */
	queries(): number;
};

