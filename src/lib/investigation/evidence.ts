// SHIELD: investigation detail pages — the Evidence tab: the raw events and
// records behind a record, as a grid the analyst can search, choose columns
// for, make denser and export as CSV. Every row links to the existing view
// of its own record (a trace, its logs, a security event, an alert, a case).
//
// Rows hold what the screens already show the caller (ids, codes, times,
// metadata), never content the caller's role does not read.
//
// Pure and client-safe.

export type EvidenceValue = string | number | boolean | null;

export type EvidenceColumn = {
	key: string;
	label: string;
	/** Identifiers and codes. */
	mono?: boolean;
	/** Shown until the analyst chooses otherwise; false keeps it in the column picker only. */
	visible?: boolean;
	/** A time, shown in the viewer's time zone. */
	time?: boolean;
};

export type EvidenceRow = {
	id: string;
	values: Record<string, EvidenceValue>;
	/** The existing view of this record: a trace, logs, Explore, a security event, an alert or a case. */
	href?: string | null;
	/** What the link opens, in a few words. */
	hrefLabel?: string | null;
};

export type EvidenceSet = {
	columns: EvidenceColumn[];
	rows: EvidenceRow[];
	/** A read hit its limit: there may be more than is shown. */
	truncated: boolean;
	/** Why some of it is not shown (a permission, content not stored). */
	note?: string | null;
};

export const EVIDENCE_ROW_LIMIT = 500;

export const emptyEvidence = (note?: string | null): EvidenceSet => ({ columns: [], rows: [], truncated: false, note: note ?? null });

const text = (v: EvidenceValue | undefined) => (v === null || v === undefined ? "" : String(v));

/** The rows whose values (in the given columns, or all of them) contain the search text. */
export function searchEvidence(rows: readonly EvidenceRow[], q: string, columns?: readonly string[]): EvidenceRow[] {
	const needle = q.trim().toLowerCase();
	if (!needle) return [...rows];
	return rows.filter((row) => (columns ?? Object.keys(row.values)).some((key) => text(row.values[key]).toLowerCase().includes(needle)));
}

/** The columns shown by default. */
export const defaultColumns = (columns: readonly EvidenceColumn[]) => columns.filter((c) => c.visible !== false).map((c) => c.key);

// A cell a spreadsheet would read as a formula is prefixed so it stays text.
const FORMULA = /^[=+\-@\t\r]/;

function csvCell(value: EvidenceValue | undefined): string {
	let out = text(value);
	if (FORMULA.test(out)) out = `'${out}`;
	return /[",\n\r]/.test(out) ? `"${out.replace(/"/g, '""')}"` : out;
}

/** The rows as CSV, in the given columns (their labels as the header), with each row's link last. */
export function evidenceCsv(columns: readonly EvidenceColumn[], rows: readonly EvidenceRow[], linkLabel: string, origin = ""): string {
	const header = [...columns.map((c) => c.label), linkLabel].map((label) => csvCell(label)).join(",");
	const lines = rows.map((row) => [...columns.map((c) => csvCell(row.values[c.key])), csvCell(row.href ? `${origin}${row.href}` : "")].join(","));
	return [header, ...lines].join("\r\n");
}

/** Builds rows from objects, with a column per key the objects carry (in first-seen order) after the given leading columns. */
export function columnsFromValues(leading: readonly EvidenceColumn[], rows: readonly EvidenceRow[], label: (key: string) => string, hiddenAfter = 8): EvidenceColumn[] {
	const out = [...leading];
	const known = new Set(leading.map((c) => c.key));
	for (const row of rows) {
		for (const key of Object.keys(row.values)) {
			if (known.has(key)) continue;
			known.add(key);
			out.push({ key, label: label(key), visible: out.length < hiddenAfter });
		}
	}
	return out;
}
