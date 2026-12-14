// SHIELD: a table beside another in the same database.
//
// Trace reads resolve a qualified `database.otel_traces` for the data source
// they run on. Tables the platform derives from it — attribute keys, the
// connector-made metric series — live in that same database, so their
// references are built from the traces reference rather than resolved again.

/** `db.otel_traces` with `name` becomes `db.name`; a bare name stays bare. */
export function siblingTableFor(tableRef: string, name: string): string {
	const dot = tableRef.lastIndexOf(".");
	return dot === -1 ? name : `${tableRef.slice(0, dot + 1)}${name}`;
}
