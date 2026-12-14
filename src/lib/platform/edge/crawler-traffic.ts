import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import { crawlerState, isCrawlerCategory, type CrawlerCategory, type CrawlerState } from "@/lib/security/crawlers/catalog";

// SHIELD: crawler handling — "Who's crawling you": Edge's request spans by
// crawler identity and verification (requests, bandwidth, top paths and
// blocked attempts), and the raw requests behind each number (the owner's
// drill-down rule). Query builders and row shaping are pure; paths are the
// first segment only (Edge never records more), clients their network.

export const CRAWLER_WINDOWS = { "1h": 3600_000, "24h": 86_400_000, "7d": 7 * 86_400_000 } as const;
export type CrawlerWindow = keyof typeof CRAWLER_WINDOWS;
export const isCrawlerWindow = (v: unknown): v is CrawlerWindow => typeof v === "string" && Object.prototype.hasOwnProperty.call(CRAWLER_WINDOWS, v);
export const CRAWLER_TRAFFIC_LIMITS = { rows: 100, paths: 5, requests: 200 } as const;

type Built = { sql: string; params: Record<string, unknown> };
const sa = (k: string) => `SpanAttributes['${k}']`;
const NAME = `if(${sa("shield360.edge.crawler.name")} != '', ${sa("shield360.edge.crawler.name")}, ${sa("shield360.edge.bot.claim")})`;
const CATEGORY = sa("shield360.edge.crawler.category");
const RESULT = sa("shield360.edge.bot.result");
const KIND = sa("shield360.edge.client.kind");
const FINDINGS = `arrayFilter(x -> x != '', arrayMap(a -> a['shield360.edge.rule'], Events.Attributes))`;
const BLOCKED = `(${sa("shield360.edge.answered")} = 'true' AND notEmpty(${FINDINGS}))`;
const RESP_SIZE = `toUInt64OrZero(${sa("http.response.body.size")})`;
const BASE = `Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND ServiceName = {service:String} AND SpanKind IN ('Server', 'SPAN_KIND_SERVER')`;
const CRAWLERISH = `(${NAME} != '' OR ${CATEGORY} != '' OR ${KIND} IN ('crawler', 'fake_crawler'))`;

const windowParams = (end: Date, window: CrawlerWindow) => ({ start: Math.floor((end.getTime() - CRAWLER_WINDOWS[window]) / 1000), end: Math.ceil(end.getTime() / 1000), service: EDGE_SERVICE });

/** Per crawler identity, verification and category over the window. */
export function crawlerTrafficQuery(table: string, end: Date, window: CrawlerWindow): Built {
	return {
		sql: `SELECT ${NAME} AS name, ${RESULT} AS result, ${KIND} AS kind, ${CATEGORY} AS category, count() AS requests, sum(${RESP_SIZE}) AS bytes,
			countIf(${BLOCKED}) AS blocked, topK(${CRAWLER_TRAFFIC_LIMITS.paths})(${sa("shield360.edge.path")}) AS paths, uniqExact(${sa("shield360.edge.client.network")}) AS networks,
			any(${sa("shield360.edge.crawler.verified_by")}) AS verified_by
			FROM ${table} WHERE ${BASE} AND ${CRAWLERISH}
			GROUP BY name, result, kind, category ORDER BY requests DESC LIMIT ${CRAWLER_TRAFFIC_LIMITS.rows}`,
		params: windowParams(end, window),
	};
}

// SHIELD: crawler drill-down — `path` narrows to one first path segment (as Edge records it).
export type CrawlerDrill = { name: string; state: CrawlerState | "any"; category: CrawlerCategory | null; blockedOnly: boolean; path?: string };
/** A first path segment as Edge records it ("/", "/robots.txt", "/_app"). */
export const CRAWLER_PATH = /^\/[A-Za-z0-9._~@+-]{0,120}$/;

/** The raw requests behind one row (or one category), newest first. */
export function crawlerRequestsQuery(table: string, end: Date, window: CrawlerWindow, drill: CrawlerDrill): Built {
	const where = [BASE, CRAWLERISH];
	const params: Record<string, unknown> = windowParams(end, window);
	if (drill.name) {
		where.push(`${NAME} = {name:String}`);
		params.name = drill.name;
	}
	if (drill.category) {
		where.push(`${CATEGORY} = {category:String}`);
		params.category = drill.category;
	}
	if (drill.state === "verified") where.push(`(${RESULT} = 'verified' OR ${KIND} = 'crawler')`);
	if (drill.state === "spoofed") where.push(`(${RESULT} = 'fake' OR ${KIND} = 'fake_crawler')`);
	if (drill.state === "claimed") where.push(`${RESULT} NOT IN ('verified', 'fake') AND ${KIND} NOT IN ('crawler', 'fake_crawler')`);
	if (drill.blockedOnly) where.push(BLOCKED);
	if (drill.path) {
		where.push(`${sa("shield360.edge.path")} = {path:String}`);
		params.path = drill.path;
	}
	return {
		sql: `SELECT toString(Timestamp) AS time, TraceId AS trace_id, SpanId AS span_id, ${sa("http.request.method")} AS method, ${sa("shield360.edge.path")} AS path,
			toUInt16OrZero(${sa("http.response.status_code")}) AS status, ${BLOCKED} AS blocked, ${FINDINGS} AS findings, ${NAME} AS name, ${RESULT} AS result, ${KIND} AS kind,
			${CATEGORY} AS category, ${sa("shield360.edge.crawler.verified_by")} AS verified_by, ${sa("shield360.edge.client.network")} AS network, ${sa("shield360.edge.route")} AS route,
			${RESP_SIZE} AS bytes, ${sa("shield360.edge.request_id")} AS request_id
			FROM ${table} WHERE ${where.join(" AND ")} ORDER BY Timestamp DESC LIMIT ${CRAWLER_TRAFFIC_LIMITS.requests}`,
		params,
	};
}

export type CrawlerTrafficRow = { name: string; state: CrawlerState; category: CrawlerCategory | null; requests: number; bytes: number; blocked: number; paths: string[]; networks: number; verifiedBy: string };
export type CrawlerRequestRow = { time: string; traceId: string; spanId: string; method: string; path: string; status: number; blocked: boolean; findings: string[]; name: string; state: CrawlerState; category: CrawlerCategory | null; verifiedBy: string; network: string; route: string; bytes: number; requestId: string };

const SAFE = /^[A-Za-z0-9 _./:@%+[\]{}-]{0,120}$/;
const text = (v: unknown) => (typeof v === "string" && SAFE.test(v) ? v : "");
const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) && n >= 0 ? n : 0;
};
const HEX = /^[0-9a-f]{1,32}$/;

export function parseCrawlerTraffic(rows: Record<string, unknown>[]): CrawlerTrafficRow[] {
	return rows.slice(0, CRAWLER_TRAFFIC_LIMITS.rows).map((r) => ({
		name: text(r.name),
		state: crawlerState(text(r.result), text(r.kind)),
		category: isCrawlerCategory(r.category) ? r.category : null,
		requests: num(r.requests),
		bytes: num(r.bytes),
		blocked: num(r.blocked),
		paths: Array.isArray(r.paths) ? r.paths.map(text).filter(Boolean).slice(0, CRAWLER_TRAFFIC_LIMITS.paths) : [],
		networks: num(r.networks),
		verifiedBy: text(r.verified_by),
	}));
}

export function parseCrawlerRequests(rows: Record<string, unknown>[]): CrawlerRequestRow[] {
	return rows.slice(0, CRAWLER_TRAFFIC_LIMITS.requests).map((r) => ({
		time: text(r.time),
		traceId: HEX.test(String(r.trace_id ?? "")) ? String(r.trace_id) : "",
		spanId: HEX.test(String(r.span_id ?? "")) ? String(r.span_id) : "",
		method: text(r.method),
		path: text(r.path),
		status: num(r.status),
		blocked: r.blocked === true || r.blocked === 1 || r.blocked === "1" || r.blocked === "true",
		findings: Array.isArray(r.findings) ? r.findings.map(text).filter(Boolean).slice(0, 8) : [],
		name: text(r.name),
		state: crawlerState(text(r.result), text(r.kind)),
		category: isCrawlerCategory(r.category) ? r.category : null,
		verifiedBy: text(r.verified_by),
		network: text(r.network),
		route: text(r.route),
		bytes: num(r.bytes),
		requestId: HEX.test(String(r.request_id ?? "")) ? String(r.request_id) : "",
	}));
}

/** The query string a drill-down asks for, parsed strictly. */
export function parseCrawlerDrill(params: URLSearchParams): { ok: true; drill: CrawlerDrill; window: CrawlerWindow } | { ok: false; field: string } {
	const window = params.get("window") ?? "24h";
	if (!isCrawlerWindow(window)) return { ok: false, field: "window" };
	const name = params.get("name") ?? "";
	if (name && !/^(signed:)?[a-z0-9.-]{1,80}$/.test(name)) return { ok: false, field: "name" };
	const state = params.get("state") ?? "any";
	if (!["any", "verified", "spoofed", "claimed"].includes(state)) return { ok: false, field: "state" };
	const category = params.get("category");
	if (category !== null && !isCrawlerCategory(category)) return { ok: false, field: "category" };
	const blocked = params.get("blocked");
	if (blocked !== null && blocked !== "1" && blocked !== "0") return { ok: false, field: "blocked" };
	const path = params.get("path");
	if (path !== null && !CRAWLER_PATH.test(path)) return { ok: false, field: "path" };
	return { ok: true, window, drill: { name, state: state as CrawlerDrill["state"], category: (category as CrawlerCategory | null) ?? null, blockedOnly: blocked === "1", ...(path ? { path } : {}) } };
}
