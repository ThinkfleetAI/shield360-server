import { intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { ch, num, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { matchAdvisories, type VulnerableComponent } from "./advisories";
import { ensurePatchFeed } from "@/lib/security/patch-feed/catalog";

// SHIELD: runtime protection (RASP) — one app's Runtime protection section:
// attacks by type and decision, the routes attacked most, the latest events
// and the packages it runs that a bundled advisory covers.
//
// Both tables are collector tables shared by every tenant on the connection:
// every query carries the tenant's predicate (and is refused without it), and
// the app name is always a bound parameter ({app:String}). Times are ones we
// produced. Counts add `count`, since repeats arrive folded into one row.
// Snippets are never read here.

export type RaspReport = {
	app: string;
	summary: { events: number; blocked: number; monitored: number; rules: number; lastSeen: string | null };
	byAttack: { attack: string; events: number; blocked: number }[];
	topRoutes: { route: string; method: string; events: number; blocked: number }[];
	recent: {
		eventId: string;
		occurredAt: string;
		attack: string;
		rule: string;
		decision: string;
		sink: string;
		source: string;
		route: string;
		method: string;
		cve: string;
		language: string;
		count: number;
	}[];
	components: { reported: number; vulnerable: VulnerableComponent[] } | null;
	/** Parts whose data is not there yet (no table) or could not be read. */
	unavailable: ("events" | "components")[];
};

const TOP = 10;
const RECENT = 25;
const MAX_COMPONENTS = 1000;
/** Components report at start and daily, so a short window still looks back this far. */
const COMPONENT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/** The queries, built without running them, so their shape is tested on its own. */
export function raspReportQueries(tenantId: string, window: Window) {
	const t = tenantPredicate(tenantId);
	const from = `FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${t} AND app = {app:String} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`;
	const componentsSince = new Date(Math.min(window.start.getTime(), window.end.getTime() - COMPONENT_LOOKBACK_MS));
	return {
		summary: `SELECT sum(count) AS events, sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision = 'monitored') AS monitored,
			uniqExact(rule) AS rules, toString(max(occurred_at)) AS last_seen ${from}`,
		byAttack: `SELECT attack, sum(count) AS events, sumIf(count, decision = 'blocked') AS blocked ${from} GROUP BY attack ORDER BY events DESC, attack`,
		topRoutes: `SELECT route, any(method) AS method, sum(count) AS events, sumIf(count, decision = 'blocked') AS blocked
			${from} AND route != '' GROUP BY route ORDER BY events DESC, route LIMIT ${TOP}`,
		recent: `SELECT event_id, toString(occurred_at) AS occurred, attack, rule, decision, sink, source, route, method, cve, language, count
			${from} ORDER BY occurred_at DESC, event_id LIMIT ${RECENT}`,
		components: `SELECT ecosystem, name, version FROM ${COLLECTOR_TABLES.raspComponents} FINAL
			WHERE ${t} AND app = {app:String} AND seen_at >= ${ch(componentsSince)} AND seen_at <= ${ch(window.end)}
			GROUP BY ecosystem, name, version ORDER BY ecosystem, name, version LIMIT ${MAX_COMPONENTS}`,
	};
}

/** SHIELD: Command — rows each organisation-wide RASP query reads per data source. */
export const RASP_COMMAND_LIMITS = { attacks: 500, routes: 10, recent: 50 } as const;

/**
 * SHIELD: Command — one data source's attacks across all its apps, for the
 * organisation-wide security view: counts per app and attack type by
 * decision, the routes attacked most, and the latest events' labels. No
 * snippet, input key or other content is read. Built without running them;
 * every query carries the tenant's predicate.
 */
export function raspCommandQueries(tenantId: string, window: Window) {
	const t = tenantPredicate(tenantId);
	const from = `FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${t} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`;
	return {
		byAppAttack: `SELECT app, attack, sum(count) AS events, sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision = 'monitored') AS monitored
			${from} GROUP BY app, attack ORDER BY events DESC, app, attack LIMIT ${RASP_COMMAND_LIMITS.attacks}`,
		topRoutes: `SELECT app, route, any(method) AS method, sum(count) AS events, sumIf(count, decision = 'blocked') AS blocked
			${from} AND route != '' GROUP BY app, route ORDER BY events DESC, app, route LIMIT ${RASP_COMMAND_LIMITS.routes}`,
		recent: `SELECT event_id, toString(occurred_at) AS occurred, app, attack, rule, decision, count
			${from} ORDER BY occurred_at DESC, event_id LIMIT ${RASP_COMMAND_LIMITS.recent}`,
	};
}

async function read<T>(query: string, tenantId: string, app: string): Promise<T[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, query_params: { app } }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (data || []) as T[];
}

async function part<T>(name: RaspReport["unavailable"][number], unavailable: RaspReport["unavailable"], run: () => Promise<T>): Promise<T | null> {
	try {
		return await run();
	} catch (err) {
		if (!unavailable.includes(name)) unavailable.push(name);
		if (!isMissingTable(err)) {
			const { consoleLog } = await import("@/utils/log");
			consoleLog(`RASP report read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
		}
		return null;
	}
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

export async function getRaspReport(tenantId: string, window: Window, app: string): Promise<RaspReport> {
	const q = raspReportQueries(tenantId, window);
	const unavailable: RaspReport["unavailable"] = [];
	const events = await part("events", unavailable, async () => {
		const [summary, byAttack, topRoutes, recent] = await Promise.all([
			read<Row>(q.summary, tenantId, app),
			read<Row>(q.byAttack, tenantId, app),
			read<Row>(q.topRoutes, tenantId, app),
			read<Row>(q.recent, tenantId, app),
		]);
		return { summary: summary[0] || {}, byAttack, topRoutes, recent };
	});
	const components = await part("components", unavailable, async () => {
		const rows = await read<Row>(q.components, tenantId, app);
		const refs = rows.map((r) => ({ app, ecosystem: str(r.ecosystem), name: str(r.name), version: str(r.version) }));
		// SHIELD: virtual patching — advisories include the CVE protection feed's.
		await ensurePatchFeed();
		return { reported: refs.length, vulnerable: matchAdvisories(refs) };
	});

	const s = events?.summary || {};
	const events_ = num(s.events);
	return {
		app,
		summary: {
			events: events_,
			blocked: num(s.blocked),
			monitored: num(s.monitored),
			rules: num(s.rules),
			lastSeen: events_ > 0 && str(s.last_seen) ? str(s.last_seen) : null,
		},
		byAttack: (events?.byAttack || []).map((r) => ({ attack: str(r.attack), events: num(r.events), blocked: num(r.blocked) })),
		topRoutes: (events?.topRoutes || []).map((r) => ({ route: str(r.route), method: str(r.method), events: num(r.events), blocked: num(r.blocked) })),
		recent: (events?.recent || []).map((r) => ({
			eventId: str(r.event_id),
			occurredAt: str(r.occurred),
			attack: str(r.attack),
			rule: str(r.rule),
			decision: str(r.decision),
			sink: str(r.sink),
			source: str(r.source),
			route: str(r.route),
			method: str(r.method),
			cve: str(r.cve),
			language: str(r.language),
			count: num(r.count),
		})),
		components,
		unavailable,
	};
}
