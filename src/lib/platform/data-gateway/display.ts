// SHIELD: agent data gateway — how Try it shows a governed answer
// to a person. Display only: the agent gets the values as the query returned
// them.
//
// A column holding any fractional number (a sum or average of Float64 money,
// say) is shown with two decimals throughout, so 119644.80999999998 reads
// 119644.81 and the column's figures line up. Whole-number columns (counts,
// ids) and text are shown as they are.

/** The columns of the rows, in order, that hold a fractional number. */
export function fractionalColumns(rows: Record<string, unknown>[]): Set<string> {
	const out = new Set<string>();
	for (const row of rows) {
		for (const [key, value] of Object.entries(row)) {
			if (typeof value === "number" && Number.isFinite(value) && !Number.isInteger(value)) out.add(key);
		}
	}
	return out;
}

/** One cell as text: fractional columns with two decimals, empty for null. */
export function formatCell(value: unknown, fractional: boolean): string {
	if (value === null || value === undefined) return "";
	if (fractional && typeof value === "number" && Number.isFinite(value)) return value.toFixed(2);
	return String(value);
}
