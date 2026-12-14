// SHIELD: log stream — the order every log read uses, and the cursor that
// continues a stream from one line. Pure and client-safe.
//
// Order. otel_logs has no ObservedTimestamp, sequence or line-number column
// (assets/clickhouse-init.sh), and lines written together (one console.log of
// an object, a stack trace) share a Timestamp to the millisecond, so ordering
// by Timestamp alone returned them shuffled. Ties are broken by where the row
// sits in storage: its part, then its offset in that part. ClickHouse keeps
// the insert order of rows with an equal sort key when it writes a part and
// when it merges parts, so within one write this is the order the lines were
// written in, and it is the same on every read of the same data.
//
// Cursor. A position is (Timestamp, part, offset). Pages continue strictly
// before or after it (keyset), never by OFFSET. A merge can rename a part
// between two page loads; only rows that share the boundary's exact
// Timestamp can then repeat or be skipped, and the stream drops repeats.

/** The tiebreak after Timestamp, ascending. */
export const LOG_TIEBREAK_COLUMNS = ["_part", "_part_offset"] as const;

/** `ORDER BY` for log lines in time order, with the tiebreak. */
export function logOrderBy(direction: "asc" | "desc"): string {
	const dir = direction === "asc" ? "ASC" : "DESC";
	return `ORDER BY Timestamp ${dir}, _part ${dir}, _part_offset ${dir}`;
}

/** The columns a read selects so each row can name its own position. */
export const LOG_POSITION_SELECT = "toString(Timestamp) AS __streamTs, _part AS __streamPart, _part_offset AS __streamRow";
const POSITION_FIELDS = ["__streamTs", "__streamPart", "__streamRow"] as const;

export type LogStreamDirection = "older" | "newer";
export const LOG_STREAM_DIRECTIONS: readonly LogStreamDirection[] = ["older", "newer"];
export const isLogStreamDirection = (v: unknown): v is LogStreamDirection => v === "older" || v === "newer";

/** One line's place in the order. */
export type LogStreamPosition = { ts: string; part: string; row: number };

const TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,9})?$/;
const PART = /^[A-Za-z0-9_-]{1,128}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;
const MAX_ROW = 2 ** 48;

function isPosition(v: unknown): v is LogStreamPosition {
	if (!v || typeof v !== "object" || Array.isArray(v)) return false;
	const { ts, part, row } = v as Record<string, unknown>;
	return typeof ts === "string" && TS.test(ts) && typeof part === "string" && PART.test(part) && typeof row === "number" && Number.isSafeInteger(row) && row >= 0 && row < MAX_ROW;
}

// Every field a position holds is ASCII (validated), so btoa/atob are enough.
function toBase64Url(text: string): string {
	const b64 = typeof btoa === "function" ? btoa(text) : Buffer.from(text, "latin1").toString("base64");
	return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): string {
	const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
	return typeof atob === "function" ? atob(padded) : Buffer.from(padded, "base64").toString("latin1");
}

/** An opaque, URL-safe cursor for a position. */
export function encodeLogCursor(position: LogStreamPosition): string {
	if (!isPosition(position)) throw new Error("not a log position");
	return toBase64Url(JSON.stringify([position.ts, position.part, position.row]));
}

/**
 * A cursor from a request. `null` when none was sent; `"invalid"` when one was
 * sent that is not a cursor encodeLogCursor issued.
 */
export function decodeLogCursor(raw: unknown): LogStreamPosition | null | "invalid" {
	if (raw === undefined || raw === null || raw === "") return null;
	if (typeof raw !== "string" || !CURSOR.test(raw)) return "invalid";
	let parsed: unknown;
	try {
		parsed = JSON.parse(fromBase64Url(raw));
	} catch {
		return "invalid";
	}
	if (!Array.isArray(parsed) || parsed.length !== 3) return "invalid";
	const position = { ts: parsed[0], part: parsed[1], row: parsed[2] };
	return isPosition(position) ? position : "invalid";
}

/** The position a read row carries (see LOG_POSITION_SELECT), as a cursor; null when it carries none. */
export function logRowCursor(row: Record<string, unknown>): string | null {
	const ts = row.__streamTs;
	const part = row.__streamPart;
	const position = { ts: typeof ts === "string" ? ts : "", part: typeof part === "string" ? part : "", row: Number(row.__streamRow) };
	return isPosition(position) ? encodeLogCursor(position) : null;
}

/** The row with its position as `streamCursor` and the helper columns removed. */
export function withStreamCursor<T extends Record<string, unknown>>(row: T): T & { streamCursor?: string } {
	const cursor = logRowCursor(row);
	const out: Record<string, unknown> = { ...row };
	for (const field of POSITION_FIELDS) delete out[field];
	if (cursor) out.streamCursor = cursor;
	return out as T & { streamCursor?: string };
}

/**
 * The conjunct that keeps rows strictly before (older) or after (newer) a
 * position, with every value bound. The coarse TimestampTime bound lets the
 * partition and primary key prune; the exact comparison follows.
 */
export function logCursorWhere(position: LogStreamPosition, direction: LogStreamDirection, bound: Record<string, unknown>): string {
	bound.streamTs = position.ts;
	bound.streamPart = position.part;
	bound.streamRow = position.row;
	const at = "toDateTime64({streamTs:String}, 9)";
	if (direction === "older") {
		return `TimestampTime <= toDateTime(${at}) AND (Timestamp < ${at} OR (Timestamp = ${at} AND (_part < {streamPart:String} OR (_part = {streamPart:String} AND _part_offset < {streamRow:UInt64}))))`;
	}
	return `TimestampTime >= toDateTime(${at}) AND (Timestamp > ${at} OR (Timestamp = ${at} AND (_part > {streamPart:String} OR (_part = {streamPart:String} AND _part_offset > {streamRow:UInt64}))))`;
}
