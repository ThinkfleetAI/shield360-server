// SHIELD: log stream — one entry per multi-line record, in the reader.
//
// A record printed over several lines (a console.log of an object, a stack
// trace) used to reach otel_logs as one row per line: the TS SDK's stdout
// capture split each write on newlines, and a container log reader without a
// recombine step does the same. New data is joined at the source; rows that
// were stored split are joined here, so they read as one entry.
//
// Rows are taken oldest first. A row joins the entry before it only when all
// of these hold:
//   - same service, resource, severity, trace id, span id and stream;
//   - the same timestamp to the millisecond as the entry's first line;
//   - it continues that entry: it starts with whitespace, or it starts with a
//     closing bracket while the entry has a bracket still open;
//   - the entry stays within LOG_GROUP_MAX_LINES and LOG_GROUP_MAX_CHARS.
// Anything else starts a new entry. Rows with different services or trace ids
// are never joined, whatever their text.

export const LOG_GROUP_MAX_LINES = 200;
export const LOG_GROUP_MAX_CHARS = 64 * 1024;

export type GroupableLogRow = {
	rowId?: unknown;
	Timestamp?: unknown;
	Body?: unknown;
	ServiceName?: unknown;
	SeverityText?: unknown;
	SeverityNumber?: unknown;
	TraceId?: unknown;
	SpanId?: unknown;
	ResourceAttributes?: unknown;
	LogAttributes?: unknown;
};

export type LogEntry<T extends GroupableLogRow = GroupableLogRow> = {
	/**
	 * Unique among the entries of one call: the first line's id, with "~2",
	 * "~3"… on later entries whose first line has the same id. A line's id is
	 * a hash of its timestamp, trace, span, severity and body, so two services
	 * writing the same text in the same instant share one. The id keys the
	 * list's rows and their measured heights, so it must not repeat (a repeat
	 * made the stream re-measure forever and the Logs page crash). What a
	 * click opens is `head`, never this.
	 */
	id: string;
	/** The first line. */
	head: T;
	/** Every line, oldest first; one for a single-line record. */
	rows: T[];
	/** The lines' bodies joined by newlines. */
	body: string;
};

const TS = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?/;

/** "YYYY-MM-DD HH:MM:SS.mmm" from a ClickHouse or ISO timestamp; "" when unreadable. */
export function logMillisecondKey(value: unknown): string {
	const match = TS.exec(String(value ?? ""));
	if (!match) return "";
	return `${match[1]} ${match[2]}.${(match[3] || "").padEnd(3, "0").slice(0, 3)}`;
}

function stableJson(value: unknown): string {
	if (!value || typeof value !== "object" || Array.isArray(value)) return "";
	const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	return JSON.stringify(entries);
}

/** What two lines must share to be one record (everything but the text). */
function sameSourceKey(row: GroupableLogRow): string {
	const attrs = row.LogAttributes && typeof row.LogAttributes === "object" ? (row.LogAttributes as Record<string, unknown>) : {};
	return JSON.stringify([
		String(row.ServiceName ?? ""),
		stableJson(row.ResourceAttributes),
		String(row.SeverityText ?? ""),
		Number(row.SeverityNumber) || 0,
		String(row.TraceId ?? ""),
		String(row.SpanId ?? ""),
		String(attrs["log.iostream"] ?? ""),
	]);
}

const OPEN = "{[(";
const CLOSE = "}])";

/** Brackets a line leaves open (negative when it closes more than it opens). Quoted text is skipped. */
export function bracketBalance(text: string): number {
	let depth = 0;
	let quote: string | null = null;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quote) {
			if (c === "\\") i++;
			else if (c === quote) quote = null;
			continue;
		}
		if (c === '"' || c === "'" || c === "`") quote = c;
		else if (OPEN.includes(c)) depth++;
		else if (CLOSE.includes(c)) depth--;
	}
	return depth;
}

/** Whether a line continues an entry that has `open` brackets unclosed. */
export function isContinuationLine(text: string, open: number): boolean {
	if (!text) return false;
	if (/^\s/.test(text)) return text.trim().length > 0;
	return open > 0 && CLOSE.includes(text[0]);
}

function rowId(row: GroupableLogRow, index: number): string {
	const id = row.rowId;
	return id === undefined || id === null || id === "" ? `row-${index}` : String(id);
}

/** Rows (oldest first) as entries (oldest first). */
export function groupLogRows<T extends GroupableLogRow>(rows: readonly T[]): LogEntry<T>[] {
	const entries: LogEntry<T>[] = [];
	const used = new Map<string, number>();
	const uniqueId = (id: string) => {
		const n = (used.get(id) ?? 0) + 1;
		used.set(id, n);
		return n === 1 ? id : `${id}~${n}`;
	};
	let current: { entry: LogEntry<T>; key: string; ms: string; open: number } | null = null;
	rows.forEach((row, index) => {
		const body = String(row.Body ?? "");
		const key = sameSourceKey(row);
		const ms = logMillisecondKey(row.Timestamp);
		if (
			current &&
			ms !== "" &&
			current.ms === ms &&
			current.key === key &&
			current.entry.rows.length < LOG_GROUP_MAX_LINES &&
			current.entry.body.length + 1 + body.length <= LOG_GROUP_MAX_CHARS &&
			isContinuationLine(body, current.open)
		) {
			current.entry.rows.push(row);
			current.entry.body += `\n${body}`;
			current.open += bracketBalance(body);
			return;
		}
		const entry: LogEntry<T> = { id: uniqueId(rowId(row, index)), head: row, rows: [row], body };
		entries.push(entry);
		current = { entry, key, ms, open: Math.max(0, bracketBalance(body)) };
	});
	return entries;
}
