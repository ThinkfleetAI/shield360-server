import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";
import { chRows, type ClickHouseTarget } from "@/lib/offboarding/clickhouse";

// The tables in a tenant database, read from ClickHouse itself rather than
// from a list kept here. A list would be out of date the day somebody added a
// table; system.tables is not.
//
// Only Shield360's own tables are ever touched: every table the platform
// creates is named shield360_* or otel_*, and a self-hosted customer's
// database may hold tables of their own that are none of our business.

export const SHIELD360_TABLE = /^(shield360_|otel_)[A-Za-z0-9_]*$/;

const VIEW_ENGINES = new Set(["View", "MaterializedView", "LiveView", "WindowView", "Dictionary"]);

/**
 * Columns never exported, whatever table they are in: a stored secret's value,
 * a password, a token, a key. What exists and what it is called is exported;
 * what it contains is not.
 */
const SECRET_COLUMN =
	/^(password|passwd|secret|secrets|token|access_token|refresh_token|id_token|api_key|apikey|authorization|cookie|credentials?|private_key|private_key_encrypted|client_secret)$|(_password|_secret|_token|_api_key|_credentials|_private_key)$/i;

/** Tables whose every column is safe except the ones named here. */
const SECRET_COLUMNS_BY_TABLE: Record<string, string[]> = {
	// The vault: names, tags and who changed them are exported; values never.
	shield360_vault: ["value"],
	// SHIELD: content capture — captured request and response contents are never exported (lib/platform/capture/table.ts).
	shield360_edge_captures: ["path", "request_headers", "request_body", "response_headers", "response_body", "credential_refs"],
};

export function isSecretColumn(table: string, column: string): boolean {
	if (SECRET_COLUMNS_BY_TABLE[table]?.includes(column)) return true;
	// `value` is a secret in the vault (above) and an ordinary measurement in
	// the metric tables, so outside the tables named above it is data.
	if (column.toLowerCase() === "value") return false;
	return SECRET_COLUMN.test(column);
}

export type TableInfo = {
	name: string;
	columns: string[];
	hasTenantColumn: boolean;
};

/** Shield360's base tables in the target's database, with their columns. */
export async function listShield360Tables(target: ClickHouseTarget): Promise<TableInfo[]> {
	const tables = await chRows<{ name: string; engine: string }>(
		target,
		"SELECT name, engine FROM system.tables WHERE database = currentDatabase() AND is_temporary = 0 ORDER BY name"
	);
	const columns = await chRows<{ table: string; name: string }>(
		target,
		"SELECT table, name FROM system.columns WHERE database = currentDatabase() ORDER BY table, position"
	);
	const byTable = new Map<string, string[]>();
	for (const c of columns) byTable.set(c.table, [...(byTable.get(c.table) || []), c.name]);
	return tables
		.filter((t) => SHIELD360_TABLE.test(t.name) && !VIEW_ENGINES.has(t.engine))
		.map((t) => {
			const cols = byTable.get(t.name) || [];
			return { name: t.name, columns: cols, hasTenantColumn: cols.includes(TENANT_COLUMN) };
		});
}

/** Backtick-quotes an identifier we have already checked is plain. */
export function ident(name: string): string {
	if (!/^[A-Za-z0-9_.]{1,256}$/.test(name)) throw new Error(`Refusing identifier "${name}"`);
	return `\`${name}\``;
}

/** The column list a table is exported with: everything but its secrets. */
export function exportColumns(table: TableInfo): string[] {
	return table.columns.filter((c) => !isSecretColumn(table.name, c));
}
