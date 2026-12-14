import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { siblingTableFor } from "@/lib/platform/telemetry/table-ref";
import { isNetwork } from "./identity";
import { IDENTITY_LINKS_TABLE, PAGE_DAILY_TABLE, PAGE_VIEWS_TABLE } from "./schema";
import {
	buildAudienceQuery,
	buildCampaignsQuery,
	buildDailyQuery,
	buildEdgeRequestsQuery,
	buildLinksQuery,
	buildLiveQuery,
	buildOverviewQuery,
	buildPageSessionsQuery,
	buildPageTotalsQuery,
	buildPagesQuery,
	buildRaspFindingsQuery,
	buildReferrersQuery,
	buildSectionsQuery,
	buildTimelineQuery,
	buildVisitorsQuery,
	type IpColumn,
	type Query,
	type Scope,
	type TimelineFilter,
	type Window,
} from "./sql";
import {
	CONFIDENCE_RANK,
	WA_LIMITS,
	WA_RANGE_MS,
	isIdentifierKind,
	parseSections,
	type Confidence,
	type IdentifierKind,
	type Subject,
	type WaAcquisition,
	type WaAudience,
	type WaCount,
	type WaIdentifier,
	type WaOverview,
	type WaPageDetail,
	type WaPageRow,
	type WaRange,
	type WaSessionRow,
	type WaSessionSort,
	type WaTimeline,
	type WaVisitorRow,
	type WaVisitors,
} from "./shared";
import type { WaFilter } from "./filters";

// SHIELD: web analytics — the reads behind the console's Web analytics tab,
// from the environment's own tables. A database no browser has reached reads
// as empty. Each query is bounded (sql.ts) and stops after QUERY_SECONDS.

export const QUERY_SECONDS = 15;

type Row = Record<string, unknown>;

const num = (v: unknown): number => {
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : 0;
};
const maybe = (v: unknown): number | null => {
	if (v === null || v === undefined || v === "") return null;
	const n = typeof v === "number" ? v : Number(v);
	return Number.isFinite(n) ? n : null;
};
const str = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const RANKS: Record<number, Confidence> = { 3: "certain", 2: "high", 1: "low" };

export type Reader = {
	tables(tenantId: string, q: Query): Promise<Row[]>;
	collector(tenantId: string, q: Query): Promise<Row[]>;
};

export const defaultReader: Reader = {
	async tables(tenantId, q) {
		const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(tenantId);
		const sql = q.sql
			.replaceAll("__PV__", siblingTableFor(scope.table, PAGE_VIEWS_TABLE))
			.replaceAll("__LINKS__", siblingTableFor(scope.table, IDENTITY_LINKS_TABLE))
			.replaceAll("__DAILY__", siblingTableFor(scope.table, PAGE_DAILY_TABLE))
			.replaceAll("__TRACES__", scope.table);
		const { err, data } = await queryScopedTracesSql(sql, scope, tenantId, { query_params: q.params, clickhouse_settings: { max_execution_time: QUERY_SECONDS } });
		if (err) {
			if (isMissingTable(err)) return [];
			throw new Error("web analytics read failed");
		}
		return Array.isArray(data) ? (data as Row[]) : [];
	},
	async collector(tenantId, q) {
		const { intelligenceDataCollector } = await import("@/lib/platform/common");
		const { data, err } = await intelligenceDataCollector({ query: q.sql, query_params: q.params, clickhouse_settings: { max_execution_time: QUERY_SECONDS } }, "query", tenantId);
		if (err) {
			if (isMissingTable(err)) return [];
			throw new Error("web analytics security read failed");
		}
		return Array.isArray(data) ? (data as Row[]) : [];
	},
};

export const windowOf = (range: WaRange, now: Date): Window => ({ since: new Date(now.getTime() - WA_RANGE_MS[range]), until: now });

const rounded = (v: unknown): number | null => {
	const n = maybe(v);
	return n === null ? null : Math.round(n);
};

export async function waOverview(scope: Scope, range: WaRange, enabled: boolean, now = new Date(), reader: Reader = defaultReader): Promise<WaOverview> {
	const w = windowOf(range, now);
	const [totals, live, days] = await Promise.all([
		reader.tables(scope.databaseConfigId, buildOverviewQuery(scope, w)),
		reader.tables(scope.databaseConfigId, buildLiveQuery(scope, now)),
		reader.tables(scope.databaseConfigId, buildDailyQuery(scope, w)),
	]);
	const t = totals[0] ?? {};
	const sessions = num(t.sessions);
	const identified = num(t.identified);
	const anonymous = num(t.anonymous);
	const summarized = num(t.summarized);
	return {
		range,
		enabled,
		pageViews: num(t.views),
		visitors: identified + anonymous,
		identifiedVisitors: identified,
		anonymousSessions: anonymous,
		sessions,
		avgEngagedMs: summarized ? Math.round(num(t.engaged) / summarized) : null,
		bounceRate: sessions ? num(t.bounces) / sessions : null,
		liveVisitors: num(live[0]?.live),
		days: days.map((d) => ({ day: str(d.day_text), views: num(d.views), visitors: num(d.visitors) })),
	};
}

export async function waPages(scope: Scope, range: WaRange, now = new Date(), reader: Reader = defaultReader): Promise<WaPageRow[]> {
	const rows = await reader.tables(scope.databaseConfigId, buildPagesQuery(scope, windowOf(range, now)));
	return rows.map((r) => ({
		path: str(r.path) || "/",
		views: num(r.views),
		visitors: num(r.visitors),
		avgEngagedMs: rounded(r.avgEngaged),
		avgScrollPct: rounded(r.avgScroll),
		exitRate: maybe(r.exitRate),
	}));
}

/** Who a session belongs to: its visitor id when it has one, else the session itself. */
function subjectOf(r: Row): Subject {
	const visitor = str(r.visitor);
	return visitor ? { kind: "visitor", value: visitor } : { kind: "session", value: str(r.session) };
}

export async function waPage(scope: Scope, range: WaRange, path: string, ip: IpColumn, sort: WaSessionSort = "recent", now = new Date(), reader: Reader = defaultReader): Promise<WaPageDetail> {
	const w = windowOf(range, now);
	const [totals, sections, sessions] = await Promise.all([
		reader.tables(scope.databaseConfigId, buildPageTotalsQuery(scope, w, path)),
		reader.tables(scope.databaseConfigId, buildSectionsQuery(scope, w, path)),
		reader.tables(scope.databaseConfigId, buildPageSessionsQuery(scope, w, path, ip, sort)),
	]);
	const t = totals[0] ?? {};
	const views = num(t.views);
	const summarized = num(t.summarized);
	return {
		range,
		path,
		views,
		visitors: num(t.visitors),
		avgEngagedMs: summarized ? rounded(t.avgEngaged) : null,
		avgScrollPct: summarized ? rounded(t.avgScroll) : null,
		// Share of all the page's views, so a summary-less view counts as not having seen it.
		sections: sections.map((r) => ({ name: str(r.name), views: num(r.views), share: views ? Math.min(1, num(r.views) / views) : 0, avgEngagedMs: Math.round(num(r.avgEngaged)), avgFirstMs: Math.round(num(r.avgFirst)) })),
		sort,
		sessions: sessions.map(
			(r): WaSessionRow => ({
				session: str(r.session),
				subject: subjectOf(r),
				startedAt: num(r.startedAt),
				pageViews: num(r.pageViews),
				engagedMs: num(r.engaged),
				scrollPct: num(r.withSummary) ? rounded(r.scroll) : null,
				country: str(r.country),
				device: str(r.device),
				browser: str(r.browser),
			})
		),
	};
}

const counts = (rows: Row[]): WaCount[] => rows.map((r) => ({ name: str(r.name), sessions: num(r.sessions), views: num(r.views) }));

export async function waAcquisition(scope: Scope, range: WaRange, now = new Date(), reader: Reader = defaultReader): Promise<WaAcquisition> {
	const w = windowOf(range, now);
	const [referrers, campaigns] = await Promise.all([reader.tables(scope.databaseConfigId, buildReferrersQuery(scope, w)), reader.tables(scope.databaseConfigId, buildCampaignsQuery(scope, w))]);
	return {
		range,
		referrers: counts(referrers),
		campaigns: campaigns.map((r) => ({ source: str(r.source), medium: str(r.medium), campaign: str(r.campaign), sessions: num(r.sessions), views: num(r.views) })),
	};
}

export async function waAudience(scope: Scope, range: WaRange, now = new Date(), reader: Reader = defaultReader): Promise<WaAudience> {
	const rows = await reader.tables(scope.databaseConfigId, buildAudienceQuery(scope, windowOf(range, now)));
	const of = (dimension: string) => counts(rows.filter((r) => r.dimension === dimension));
	return { range, countries: of("country"), devices: of("device"), browsers: of("browser") };
}

const KIND_CONFIDENCE: Record<string, Confidence> = { visitor: "certain", session: "certain", fingerprint: "high", ip: "low" };

export async function waVisitors(scope: Scope, range: WaRange, clientIps: boolean, filter: WaFilter = {}, now = new Date(), reader: Reader = defaultReader): Promise<WaVisitors> {
	const rows = await reader.tables(scope.databaseConfigId, buildVisitorsQuery(scope, windowOf(range, now), clientIps ? "address" : "network", filter));
	return {
		range,
		clientIps,
		filter,
		rows: rows.map((r): WaVisitorRow => {
			const kind = str(r.kind);
			const ip = str(r.ip);
			const subject: Subject =
				kind === "visitor"
					? { kind: "visitor", value: str(r.visitor) }
					: kind === "fingerprint"
						? { kind: "fingerprint", value: str(r.fp), ip }
						: kind === "ip"
							? { kind: "ip", value: ip }
							: { kind: "session", value: str(r.key) };
			return {
				subject,
				confidence: KIND_CONFIDENCE[kind] ?? "low",
				sessions: num(r.sessions),
				pageViews: num(r.pageViews),
				engagedMs: num(r.engaged),
				firstSeen: num(r.firstSeen),
				lastSeen: num(r.lastSeen),
				country: str(r.country),
				device: str(r.device),
				browser: str(r.browser),
				ip,
			};
		}),
	};
}

// ---------------------------------------------------------------------------
// Timelines.

const identifierRows = (rows: Row[]): WaIdentifier[] =>
	rows
		.filter((r) => isIdentifierKind(r.kind))
		.map((r) => ({ kind: r.kind as IdentifierKind, value: str(r.value), confidence: RANKS[num(r.rank)] ?? "low", firstSeen: num(r.firstSeen), lastSeen: num(r.lastSeen) }));

/** Keeps the strongest link per identifier. */
function merge(into: Map<string, WaIdentifier>, found: WaIdentifier[], cap: Confidence | null = null) {
	for (const id of found) {
		const confidence = cap && CONFIDENCE_RANK[id.confidence] > CONFIDENCE_RANK[cap] ? cap : id.confidence;
		const key = `${id.kind}|${id.value}`;
		const known = into.get(key);
		if (!known || CONFIDENCE_RANK[confidence] > CONFIDENCE_RANK[known.confidence]) into.set(key, { ...id, confidence, firstSeen: Math.min(id.firstSeen, known?.firstSeen ?? id.firstSeen), lastSeen: Math.max(id.lastSeen, known?.lastSeen ?? id.lastSeen) });
	}
}

/**
 * The identifiers tied to a visitor or session: its direct links, then the
 * sessions of any visitor id those certain links reach — two hops at most,
 * each LIMITed. Address links are reported (low confidence) but never
 * followed: one office address would join every visitor behind it.
 */
export async function identityOf(scope: Scope, w: Window, subject: Subject, reader: Reader = defaultReader): Promise<{ identifiers: WaIdentifier[]; sessions: string[] }> {
	const seedKind: IdentifierKind = subject.kind === "visitor" ? "visitor_id" : "session";
	const found = new Map<string, WaIdentifier>();
	const first = identifierRows(await reader.tables(scope.databaseConfigId, buildLinksQuery(scope, w, seedKind, [subject.value])));
	merge(found, first);
	const visitors = first.filter((i) => i.kind === "visitor_id" && i.confidence === "certain").map((i) => i.value);
	if (seedKind === "session" && visitors.length) {
		const second = identifierRows(await reader.tables(scope.databaseConfigId, buildLinksQuery(scope, w, "visitor_id", visitors)));
		// A second hop is never surer than "high" for anything but sessions of the same visitor id.
		merge(found, second.filter((i) => !(i.kind === "session" && i.value === subject.value)).map((i) => (i.kind === "session" && i.confidence === "certain" ? i : { ...i, confidence: i.confidence === "certain" ? "high" : i.confidence })));
	}
	const sessions = new Set<string>(subject.kind === "session" ? [subject.value] : []);
	for (const id of found.values()) if (id.kind === "session" && id.confidence === "certain") sessions.add(id.value);
	const identifiers = Array.from(found.values())
		.sort((a, b) => CONFIDENCE_RANK[b.confidence] - CONFIDENCE_RANK[a.confidence] || b.lastSeen - a.lastSeen)
		.slice(0, WA_LIMITS.links);
	return { identifiers, sessions: Array.from(sessions).slice(0, WA_LIMITS.links) };
}

const ipKindOf = (value: string): "address" | "network" => (isNetwork(value) ? "network" : "address");

export type TimelineAccess = { clientIps: boolean; security: boolean };

export async function waTimeline(scope: Scope, range: WaRange, subject: Subject, access: TimelineAccess, now = new Date(), reader: Reader = defaultReader): Promise<WaTimeline> {
	const w = windowOf(range, now);
	const ipColumn: IpColumn = access.clientIps ? "address" : "network";
	let identifiers: WaIdentifier[] = [];
	let filter: TimelineFilter;
	if (subject.kind === "visitor" || subject.kind === "session") {
		const identity = await identityOf(scope, w, subject, reader);
		identifiers = identity.identifiers;
		filter = { by: "sessions", sessions: identity.sessions.length ? identity.sessions : subject.kind === "session" ? [subject.value] : [] };
	} else if (subject.kind === "fingerprint") {
		const ip = subject.ip ?? "";
		filter = { by: "fingerprint", fp: subject.value, ip, ipKind: ipKindOf(ip) };
		identifiers = identifierRows(await reader.tables(scope.databaseConfigId, buildLinksQuery(scope, w, "browser_fp", [subject.value])));
	} else {
		filter = { by: "ip", ip: subject.value, ipKind: ipKindOf(subject.value) };
		identifiers = identifierRows(await reader.tables(scope.databaseConfigId, buildLinksQuery(scope, w, "ip", [subject.value])));
	}
	if (!access.clientIps) identifiers = identifiers.filter((i) => i.kind !== "ip" || isNetwork(i.value));
	const views = filter.by === "sessions" && !filter.sessions.length ? [] : await reader.tables(scope.databaseConfigId, buildTimelineQuery(scope, w, filter, ipColumn));

	let security: WaTimeline["security"] = null;
	if (subject.kind === "ip" && access.security) {
		const ipKind = ipKindOf(subject.value);
		const edge = await reader.tables(scope.databaseConfigId, buildEdgeRequestsQuery(w, subject.value, ipKind));
		const traces = Array.from(new Set(edge.map((r) => str(r.traceId)).filter(Boolean)));
		const rasp = traces.length ? await reader.collector(scope.databaseConfigId, buildRaspFindingsQuery(scope.databaseConfigId, w, traces)) : [];
		const list = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
		security = {
			edge: edge.map((r) => ({ at: num(r.at), traceId: str(r.traceId), method: str(r.method), route: str(r.route), status: num(r.status), findings: list(r.findings), attacks: list(r.attacks), kind: str(r.kind), country: str(r.country) })),
			rasp: rasp.map((r) => ({ at: num(r.at), app: str(r.app), route: str(r.route), attack: str(r.attack), rule: str(r.rule), decision: str(r.decision), count: num(r.count), traceId: str(r.traceId) })),
		};
	}

	return {
		range,
		subject,
		identifiers,
		views: views
			.map((r) => ({
				pageViewId: str(r.pageViewId),
				session: str(r.session),
				at: num(r.at),
				path: str(r.path),
				engagedMs: num(r.engaged),
				scrollPct: num(r.scroll),
				sections: parseSections(str(r.sections)),
				referrer: str(r.referrer),
				campaign: str(r.campaign),
				country: str(r.country),
				device: str(r.device),
				browser: str(r.browser),
				ip: str(r.ip),
			}))
			.sort((a, b) => a.at - b.at),
		security,
		securityHidden: subject.kind === "ip" && !access.security,
		clientIps: access.clientIps,
	};
}
