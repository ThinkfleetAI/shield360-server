// SHIELD: unified explore — log lines and spans in one list, newest first.
// Pure and client-safe.
//
// Each source is read a page at a time, newest first, from where the last
// page left it (its own keyset cursor: a log line's stream position, a
// span's Timestamp and SpanId; or an offset for a source whose rows carry
// none). The two pages are merged by time and the newest `limit` rows kept;
// the rows of a source that were not kept are read again next time from the
// last row of it that was. So every row appears once, in time order, and no
// read ever skips rows by OFFSET on ClickHouse.
//
// The cursor the client holds is opaque (base64url JSON) and is checked part
// by part on the way back in: a log position must be one encodeLogCursor
// issued, a span position one parseListCursor accepts.

import { decodeLogCursor } from "@/lib/platform/logs/stream";
import { parseListCursor, type ListCursor } from "@/lib/platform/request/list-page";

export type ExploreKind = "log" | "span";

/** One row of the merged list: which kind, its id, its time (canonical, sortable) and the record as its own list returns it. */
export type ExploreRow = { kind: ExploreKind; id: string; time: string; record: Record<string, unknown> };

/** Where one source continues: a keyset cursor, or an offset, or nowhere (done). */
export type LogPlace = { cursor?: string; offset?: number; done?: boolean };
export type SpanPlace = { cursor?: ListCursor; offset?: number; done?: boolean };
export type ExploreCursor = { logs: LogPlace; spans: SpanPlace };

export const EXPLORE_START: ExploreCursor = Object.freeze({ logs: {}, spans: {} }) as ExploreCursor;

/** Rows per page, and the most a page may ask for. */
export const EXPLORE_PAGE = 50;
export const EXPLORE_MAX_PAGE = 200;
/** The longest cursor accepted. */
export const EXPLORE_MAX_CURSOR = 2048;
/** The largest offset a source may continue from (paging past it is a narrower search). */
export const EXPLORE_MAX_OFFSET = 10_000;

const ISO = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * A time as "YYYY-MM-DD HH:MM:SS.fffffffff" (UTC), which sorts as text in
 * time order; "" when it cannot be read. ClickHouse returns DateTime64(9)
 * as UTC without a zone; an ISO string with a zone is moved to UTC (to the
 * millisecond, as Date can).
 */
export function exploreTimeKey(value: unknown): string {
	if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : exploreTimeKey(value.toISOString());
	if (typeof value === "number") return Number.isFinite(value) ? exploreTimeKey(new Date(value).toISOString()) : "";
	if (typeof value !== "string") return "";
	const match = ISO.exec(value.trim());
	if (!match) return "";
	const [, date, clock, fraction = "", zone] = match;
	if (zone && zone !== "Z") {
		const parsed = new Date(value.trim());
		if (Number.isNaN(parsed.getTime())) return "";
		const iso = parsed.toISOString();
		const sub = fraction.length > 3 ? fraction.slice(3) : "";
		return `${iso.slice(0, 10)} ${iso.slice(11, 19)}.${(iso.slice(20, 23) + sub).padEnd(9, "0")}`;
	}
	return `${date} ${clock}.${fraction.padEnd(9, "0")}`;
}

/** The keyset cursor after a span row (its Timestamp to the column's precision, and SpanId); null when it has none. */
export function spanRowCursor(row: Record<string, unknown>): ListCursor | null {
	const raw = typeof row.Timestamp === "string" ? row.Timestamp.trim() : "";
	const ts = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,9})?$/.test(raw) ? raw : exploreTimeKey(row.Timestamp);
	const parsed = parseListCursor({ ts, spanId: typeof row.SpanId === "string" ? row.SpanId : "" });
	return parsed && parsed !== "invalid" ? parsed : null;
}

/** The stream cursor a log row carries; null when it has none. */
export function logRowCursor(row: Record<string, unknown>): string | null {
	const cursor = row.streamCursor;
	if (typeof cursor !== "string") return null;
	const decoded = decodeLogCursor(cursor);
	return decoded && decoded !== "invalid" ? cursor : null;
}

function toBase64Url(text: string): string {
	const b64 = typeof btoa === "function" ? btoa(text) : Buffer.from(text, "latin1").toString("base64");
	return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: string): string {
	const b64 = text.replace(/-/g, "+").replace(/_/g, "/");
	const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
	return typeof atob === "function" ? atob(padded) : Buffer.from(padded, "base64").toString("latin1");
}

/** An opaque, URL-safe cursor (every part is ASCII once validated). */
export function encodeExploreCursor(cursor: ExploreCursor): string {
	const compact = {
		l: cursor.logs.done ? 0 : cursor.logs.cursor ?? (cursor.logs.offset ? { o: cursor.logs.offset } : null),
		s: cursor.spans.done ? 0 : cursor.spans.cursor ? [cursor.spans.cursor.ts, cursor.spans.cursor.spanId] : cursor.spans.offset ? { o: cursor.spans.offset } : null,
	};
	return toBase64Url(JSON.stringify(compact));
}

const isOffset = (v: unknown): v is { o: number } =>
	!!v && typeof v === "object" && !Array.isArray(v) && Number.isSafeInteger((v as { o?: unknown }).o) && (v as { o: number }).o > 0 && (v as { o: number }).o <= EXPLORE_MAX_OFFSET;

/** A cursor from a request: EXPLORE_START when none was sent, "invalid" when one was sent that this module did not issue. */
export function decodeExploreCursor(raw: unknown): ExploreCursor | "invalid" {
	if (raw === undefined || raw === null || raw === "") return { logs: {}, spans: {} };
	if (typeof raw !== "string" || raw.length > EXPLORE_MAX_CURSOR || !/^[A-Za-z0-9_-]+$/.test(raw)) return "invalid";
	let parsed: unknown;
	try {
		parsed = JSON.parse(fromBase64Url(raw));
	} catch {
		return "invalid";
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return "invalid";
	const { l, s } = parsed as { l?: unknown; s?: unknown };
	let logs: LogPlace;
	if (l === 0) logs = { done: true };
	else if (l === null || l === undefined) logs = {};
	else if (typeof l === "string") {
		const position = decodeLogCursor(l);
		if (!position || position === "invalid") return "invalid";
		logs = { cursor: l };
	} else if (isOffset(l)) logs = { offset: l.o };
	else return "invalid";
	let spans: SpanPlace;
	if (s === 0) spans = { done: true };
	else if (s === null || s === undefined) spans = {};
	else if (Array.isArray(s) && s.length === 2) {
		const position = parseListCursor({ ts: s[0], spanId: s[1] });
		if (!position || position === "invalid") return "invalid";
		spans = { cursor: position };
	} else if (isOffset(s)) spans = { offset: s.o };
	else return "invalid";
	return { logs, spans };
}

/** A log record as a merged row; null when it has no time to place it by. */
export function logToExploreRow(record: Record<string, unknown>): ExploreRow | null {
	const time = exploreTimeKey(record.Timestamp);
	if (!time) return null;
	return { kind: "log", id: String(record.rowId ?? ""), time, record };
}

/** A span record as a merged row; null when it has no time to place it by. */
export function spanToExploreRow(record: Record<string, unknown>): ExploreRow | null {
	const time = exploreTimeKey(record.Timestamp);
	if (!time) return null;
	return { kind: "span", id: String(record.SpanId ?? ""), time, record };
}

/** Newest first; at the same instant a span (the step) before the lines written inside it, then by id so the order is stable. */
export function compareExploreRows(a: ExploreRow, b: ExploreRow): number {
	if (a.time !== b.time) return a.time < b.time ? 1 : -1;
	if (a.kind !== b.kind) return a.kind === "span" ? -1 : 1;
	return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/**
 * One merged page from each source's page (each newest first, at most
 * `limit` rows, read from `from`), and where each source continues. A source
 * not read this time (`null`) keeps its place.
 */
export function mergeExplorePage({
	logs,
	spans,
	limit,
	from,
}: {
	logs: Record<string, unknown>[] | null;
	spans: Record<string, unknown>[] | null;
	limit: number;
	from: ExploreCursor;
}): { rows: ExploreRow[]; next: ExploreCursor | null } {
	const logRows = (logs || []).map(logToExploreRow).filter((r): r is ExploreRow => !!r);
	const spanRows = (spans || []).map(spanToExploreRow).filter((r): r is ExploreRow => !!r);
	const merged = [...logRows, ...spanRows].sort(compareExploreRows).slice(0, Math.max(0, limit));
	const keptLogs = merged.filter((r) => r.kind === "log");
	const keptSpans = merged.filter((r) => r.kind === "span");

	const nextLogs = ((): LogPlace => {
		if (from.logs.done || logs === null) return logs === null ? { ...from.logs } : { done: true };
		const all = keptLogs.length === logRows.length;
		if (all && (logs.length < limit || logs.length === 0)) return { done: true };
		// A full page with no row that can be placed in time cannot move on.
		if (!logRows.length) return { done: true };
		if (!keptLogs.length) return { ...from.logs };
		const cursor = logRowCursor(keptLogs[keptLogs.length - 1].record);
		if (cursor) return { cursor };
		const offset = (from.logs.offset || 0) + keptLogs.length;
		return offset > EXPLORE_MAX_OFFSET ? { done: true } : { offset };
	})();
	const nextSpans = ((): SpanPlace => {
		if (from.spans.done || spans === null) return spans === null ? { ...from.spans } : { done: true };
		const all = keptSpans.length === spanRows.length;
		if (all && (spans.length < limit || spans.length === 0)) return { done: true };
		if (!spanRows.length) return { done: true };
		if (!keptSpans.length) return { ...from.spans };
		const cursor = spanRowCursor(keptSpans[keptSpans.length - 1].record);
		if (cursor) return { cursor };
		const offset = (from.spans.offset || 0) + keptSpans.length;
		return offset > EXPLORE_MAX_OFFSET ? { done: true } : { offset };
	})();
	const next = { logs: nextLogs, spans: nextSpans };
	return { rows: merged, next: next.logs.done && next.spans.done ? null : next };
}

export type ExploreBucket = { label: string; at: number | null; logs: number; spans: number };

function bucketKey(label: string): { key: string; at: number | null } {
	const iso = exploreTimeKey(label);
	if (iso) {
		const at = Date.parse(`${iso.slice(0, 10)}T${iso.slice(11, 23)}Z`);
		return { key: iso, at: Number.isFinite(at) ? at : null };
	}
	return { key: label, at: null };
}

/** The two volume series as one, by bucket, oldest first. */
export function mergeExploreBuckets(logs: { label: string; count: number }[], spans: { label: string; count: number }[]): ExploreBucket[] {
	const byKey = new Map<string, ExploreBucket>();
	const add = (rows: { label: string; count: number }[], field: "logs" | "spans") => {
		for (const row of rows || []) {
			const label = String(row?.label ?? "");
			if (!label) continue;
			const { key, at } = bucketKey(label);
			const bucket = byKey.get(key) || { label, at, logs: 0, spans: 0 };
			const count = Number(row.count);
			bucket[field] += Number.isFinite(count) ? count : 0;
			byKey.set(key, bucket);
		}
	};
	add(logs, "logs");
	add(spans, "spans");
	return Array.from(byKey.entries())
		.sort(([a, x], [b, y]) => (x.at !== null && y.at !== null ? x.at - y.at : a < b ? -1 : a > b ? 1 : 0))
		.map(([, bucket]) => bucket);
}
