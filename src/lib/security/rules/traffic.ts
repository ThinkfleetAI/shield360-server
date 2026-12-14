import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { CRS_CATEGORIES_OF, RASP_TYPES_OF, ALL_RASP_TYPES } from "./compile";
import { crawlerCategoriesOf, isWholeFamily, type SecurityRule } from "./model";

// SHIELD: security rules engine — what a rule would have matched in the last
// day: hit counts for every rule on the page (one bounded query per source,
// whatever the number of rules) and "Test against the last 24 hours" for a
// draft with a few masked examples. Pure SQL builders; the routes run them.
//
// Approximate by nature, and the page says so: Edge reports a request's first
// path segment (/api for /api/chat/x) and, unless full client addresses are
// on, its /24 network; RASP events carry no client address, so a rule with a
// source is counted at Edge only.
//
// Edge request spans live in the environment's own traces table (the tenant
// boundary is the database); RASP events in a shared collector table, so its
// queries carry the tenant predicate. Every value is a bound parameter.

export const TRAFFIC_WINDOW_MS = 86_400_000;

/** A ClickHouse time literal (as collector/queries.ts `ch`, without its server imports). */
const ch = (date: Date) => `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;
export const HITS_MAX_RULES = 100;
export const SAMPLE_LIMIT = 5;
export const TRAFFIC_SETTINGS = { max_execution_time: 10 };

export type Built = { sql: string; params: Record<string, unknown> };

const attr = (k: string) => `SpanAttributes['${k}']`;
const IP = `if(${attr("shield360.edge.client.ip")} != '', ${attr("shield360.edge.client.ip")}, splitByChar('/', ${attr("shield360.edge.client.network")})[1])`;
const anyEvent = (cond: string) => `arrayExists(a -> ${cond}, Events.Attributes)`;

/** A path prefix as Edge reports it: its first segment ("/api" for "/api/chat"). */
export const firstSegment = (path: string) => {
	const p = path.replace(/^\//, "").split("/")[0];
	return p ? `/${p}` : "/";
};

/** The SQL condition over Edge request spans for one rule, with its parameters prefixed `p`; null when Edge cannot say. */
export function edgeCondition(rule: SecurityRule, p: string, params: Record<string, unknown>): string | null {
	const parts: string[] = [];
	const { threat, source, target } = rule;
	switch (threat.kind) {
		case "any_request":
			break;
		case "any_attack":
			parts.push(anyEvent(`a['shield360.edge.waf.attacks'] != ''`));
			break;
		case "attack":
			if (threat.category === "prompt_injection") {
				parts.push(anyEvent(`a['shield360.edge.rule'] = 'ai_app.injection'`));
			} else {
				const cats = CRS_CATEGORIES_OF[threat.category];
				if (!cats.length) return null;
				params[`${p}k`] = cats;
				parts.push(anyEvent(`hasAny(splitByChar(',', a['shield360.edge.waf.attacks']), {${p}k:Array(String)})`));
			}
			break;
		case "managed_rule":
			params[`${p}m`] = String(threat.ruleId);
			parts.push(anyEvent(`has(splitByChar(',', a['shield360.edge.waf.rules']), {${p}m:String})`));
			break;
		case "bot":
			parts.push(anyEvent(`a['shield360.edge.rule'] = 'bot.fake'`));
			break;
		case "rate":
			parts.push(anyEvent(`a['shield360.edge.rule'] = 'ratelimit.exceeded'`));
			break;		// Raw rules: counted by what their layer reports (RASP: custom.<id>), never as every request.
		case "rasp_expression":
		case "edge_entry":
		// SHIELD: behavior learning — no request attribute says it; the behavior view counts its anomalies.
		case "abnormal_behavior":
			return null;
		// SHIELD: network layer — connections at the cloud firewall are not in Edge's request spans.
		case "port":
			return null;
		// SHIELD: Edge firewall rules — packets are counted by Edge's firewall (its heartbeat), not in request spans.
		case "edge_firewall":
			return null;
	}
	if (source.kind === "cidr") {
		const cidrs = source.cidrs.map((c) => (c.includes("/") ? c : `${c}/${c.includes(":") ? 128 : 32}`));
		if (!cidrs.every(isWholeFamily) || cidrs.length < 2) {
			params[`${p}c`] = cidrs;
			parts.push(`(isIPv4String(${IP}) OR isIPv6String(${IP})) AND arrayExists(c -> isIPAddressInRange(${IP}, c), {${p}c:Array(String)})`);
		}
	} else if (source.kind === "geo") {
		const inside: string[] = [];
		if (source.countries.length) {
			params[`${p}g`] = source.countries;
			inside.push(`${attr("shield360.edge.geo.country")} IN {${p}g:Array(String)}`);
		}
		if (source.asns.length) {
			params[`${p}n`] = source.asns.map(String);
			inside.push(`${attr("shield360.edge.as.number")} IN {${p}n:Array(String)}`);
		}
		parts.push(`${source.except ? "NOT " : ""}(${inside.join(" OR ")})`);
	} else if (source.kind === "crawler") {
		// SHIELD: crawler rules — the category and name Edge recorded on the request.
		params[`${p}cc`] = crawlerCategoriesOf(source);
		parts.push(`${attr("shield360.edge.crawler.category")} IN {${p}cc:Array(String)}`);
		if (source.names.length) {
			params[`${p}cn`] = source.names;
			parts.push(`${attr("shield360.edge.crawler.name")} IN {${p}cn:Array(String)}`);
		}
	} else if (source.kind === "our_people" || source.kind === "identity" || source.kind === "client_type") {
		// SHIELD: client type — Edge spans do not carry Defend's classification.
		// SHIELD: identity-aware access — who was signed in is not in past traffic in a form to match groups by.
		return null;
	}
	if (target.apps.length) {
		params[`${p}a`] = target.apps;
		parts.push(`${attr("shield360.rasp.app")} IN {${p}a:Array(String)}`);
	}
	if (target.paths.length) {
		params[`${p}s`] = Array.from(new Set(target.paths.map(firstSegment)));
		parts.push(`${attr("shield360.edge.path")} IN {${p}s:Array(String)}`);
	}
	if (target.methods.length) {
		params[`${p}x`] = target.methods;
		parts.push(`${attr("http.request.method")} IN {${p}x:Array(String)}`);
	}
	return parts.length ? parts.map((x) => `(${x})`).join(" AND ") : "1";
}

/** The condition over RASP events for one rule; null when RASP events cannot say (a source, or a threat RASP has no check for). */
export function raspCondition(rule: SecurityRule, p: string, params: Record<string, unknown>): string | null {
	const { threat, source, target } = rule;
	if (source.kind !== "any") return null;
	const parts: string[] = [];
	if (threat.kind === "attack") {
		const types = RASP_TYPES_OF[threat.category];
		if (!types.length) return null;
		params[`${p}t`] = types;
		parts.push(`attack IN {${p}t:Array(String)}`);
	} else if (threat.kind === "any_attack") {
		params[`${p}t`] = ALL_RASP_TYPES;
		parts.push(`attack IN {${p}t:Array(String)}`);
	} else {
		return null;
	}
	if (target.apps.length) {
		params[`${p}a`] = target.apps;
		parts.push(`app IN {${p}a:Array(String)}`);
	}
	if (target.paths.length) {
		params[`${p}s`] = target.paths;
		parts.push(`arrayExists(x -> route = x OR startsWith(route, concat(x, '/')), {${p}s:Array(String)})`);
	}
	if (target.methods.length) {
		params[`${p}x`] = target.methods;
		parts.push(`method IN {${p}x:Array(String)}`);
	}
	return parts.map((x) => `(${x})`).join(" AND ");
}

const windowParams = (now: Date) => {
	const end = Math.ceil(now.getTime() / 1000);
	return { start: end - TRAFFIC_WINDOW_MS / 1000, end };
};

/** One column per rule (h0, h1, …) over the last day of Edge request spans. Null when no rule can be counted there. */
export function buildEdgeHitsQuery(table: string, rules: SecurityRule[], now: Date): { built: Built; columns: Record<string, string> } | null {
	const params: Record<string, unknown> = windowParams(now);
	const columns: Record<string, string> = {};
	const metrics: string[] = [];
	rules.slice(0, HITS_MAX_RULES).forEach((rule, i) => {
		const cond = edgeCondition(rule, `r${i}`, params);
		if (cond === null) return;
		columns[rule.id] = `h${i}`;
		metrics.push(`countIf(${cond}) AS h${i}`);
	});
	if (!metrics.length) return null;
	return {
		built: {
			sql: `SELECT ${metrics.join(", ")} FROM ${table}
				WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND ${attr("shield360.edge.request_id")} != ''`,
			params,
		},
		columns,
	};
}

/**
 * One column per rule over the last day of RASP events, plus the hits the
 * SDKs reported for each compiled or own custom rule (`custom.<id>`).
 */
export function buildRaspHitsQuery(tenantId: string, rules: SecurityRule[], ruleIds: string[], now: Date): { built: Built; columns: Record<string, string>; reported: Record<string, string> } | null {
	const params: Record<string, unknown> = {};
	const columns: Record<string, string> = {};
	const reported: Record<string, string> = {};
	const metrics: string[] = [];
	rules.slice(0, HITS_MAX_RULES).forEach((rule, i) => {
		const cond = raspCondition(rule, `r${i}`, params);
		if (cond === null) return;
		columns[rule.id] = `h${i}`;
		metrics.push(`sumIf(count, ${cond}) AS h${i}`);
	});
	ruleIds.slice(0, HITS_MAX_RULES).forEach((id, i) => {
		params[`e${i}`] = `custom.${id}`;
		reported[id] = `e${i}`;
		metrics.push(`sumIf(count, rule = {e${i}:String}) AS e${i}`);
	});
	if (!metrics.length) return null;
	const since = new Date(now.getTime() - TRAFFIC_WINDOW_MS);
	return {
		built: { sql: `SELECT ${metrics.join(", ")} FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(since)} AND occurred_at <= ${ch(now)}`, params },
		columns,
		reported,
	};
}

/** A few masked examples of what a rule matched at Edge: the time, method, first path segment, the client's network and country. */
export function buildEdgeSampleQuery(table: string, rule: SecurityRule, now: Date): Built | null {
	const params: Record<string, unknown> = windowParams(now);
	const cond = edgeCondition(rule, "s", params);
	if (cond === null) return null;
	return {
		sql: `SELECT toString(Timestamp) AS time, ${attr("http.request.method")} AS method, ${attr("shield360.edge.path")} AS path,
				${attr("shield360.edge.client.network")} AS network, ${attr("shield360.edge.geo.country")} AS country, ${attr("shield360.rasp.app")} AS app,
				${attr("shield360.edge.route")} AS route, toString(SpanAttributes['http.response.status_code']) AS status, TraceId AS trace_id
			FROM ${table}
			WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND ${attr("shield360.edge.request_id")} != '' AND ${cond}
			ORDER BY Timestamp DESC LIMIT ${SAMPLE_LIMIT}`,
		params,
	};
}

/** SHIELD: security drill-down — traceId opens the request's raw logs. */
export type TrafficSample = { time: string; method: string; path: string; client: string; country: string; app: string; route: string; status: string; traceId: string };

const text = (v: unknown, max = 64) => (typeof v === "string" ? v.slice(0, max) : v === null || v === undefined ? "" : String(v).slice(0, max));

/** A sample row, the client masked to its network (never a full address). */
export function toSample(r: Record<string, unknown>): TrafficSample {
	const network = text(r.network);
	const traceId = text(r.trace_id, 32);
	return { time: text(r.time, 32), method: text(r.method, 10), path: text(r.path), client: network || "—", country: text(r.country, 2), app: text(r.app, 128), route: text(r.route, 32), status: text(r.status, 3), traceId: /^[0-9a-f]{16,32}$/i.test(traceId) ? traceId : "" };
}
