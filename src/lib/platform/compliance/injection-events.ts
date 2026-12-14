import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { bucketExpression, bucketOf, ch, num, readCollector, Window } from "@/lib/platform/collector/queries";
import { toCsv, Cell } from "@/lib/platform/collector/spend-export";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { isValidTimeZone } from "@/lib/timezone";
import { INJECTION_SOURCES } from "@/lib/security/injection/detector";
import { safeForDisplay } from "@/lib/platform/retention/sensitive";
import { appNameOf, INJECTION_APP_SQL, isValidAppName } from "@/lib/security/app-identity";

// Compliance → Prompt injection: every time a coding agent's hooks or the MCP
// gateway found text trying to take over an agent, what matched, and what was
// done. Only rule ids, scores, masked snippets and keyed fingerprints are held;
// the content never reached Shield360.

const TABLE = COLLECTOR_TABLES.injectionEvents;

export const INJECTION_ACTIONS = ["block", "warn"] as const;
// SHIELD: "api" is the guard check API (POST /api/guard/check); "proxy" is the
// AI proxy (`shield360 proxy serve`), which checks each request's newest turn.
export const INJECTION_ORIGINS = ["coding_agent", "gateway", "api", "proxy"] as const;

export type InjectionEventFilters = {
	action?: (typeof INJECTION_ACTIONS)[number];
	origin?: (typeof INJECTION_ORIGINS)[number];
	source?: string;
	category?: string;
	rule?: string;
	client?: string;
	/** SHIELD: security per app — the app (service.name) a detection was made for. */
	app?: string;
	userName?: string;
	agentName?: string;
	fingerprint?: string;
};

const FINGERPRINT = /^[0-9a-f]{16}$/;
const TOKEN = /^[a-z0-9_.-]{1,64}$/;

/** Filters from a request body, keeping only well-formed values. */
export function parseInjectionFilters(body: unknown): InjectionEventFilters {
	const raw = (body || {}) as Record<string, unknown>;
	const token = (value: unknown) => (typeof value === "string" && TOKEN.test(value) ? value : undefined);
	const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 256) : undefined);
	return {
		action: INJECTION_ACTIONS.find((a) => a === raw.action),
		origin: INJECTION_ORIGINS.find((o) => o === raw.origin),
		source: INJECTION_SOURCES.find((s) => s === raw.source),
		category: token(raw.category),
		rule: token(raw.rule),
		client: token(raw.client),
		app: appNameOf(raw.app) || undefined,
		userName: text(raw.userName),
		agentName: text(raw.agentName),
		fingerprint: typeof raw.fingerprint === "string" && FINGERPRINT.test(raw.fingerprint) ? raw.fingerprint : undefined,
	};
}

function whereClause(tenantId: string, window: Window, f: InjectionEventFilters): string {
	const parts = [tenantPredicate(tenantId), `occurred_at >= ${ch(window.start)}`, `occurred_at <= ${ch(window.end)}`];
	if (f.action) parts.push(`action = '${f.action}'`);
	if (f.origin) parts.push(`origin = '${f.origin}'`);
	if (f.source) parts.push(`source = '${f.source}'`);
	if (f.category) parts.push(`has(splitByChar(',', categories), '${esc(f.category)}')`);
	if (f.rule) parts.push(`has(splitByChar(',', rules), '${esc(f.rule)}')`);
	if (f.client) parts.push(`client = '${esc(f.client)}'`);
	// SHIELD: security per app — the name is checked against the service-name shape (no quote can reach here).
	if (f.app && isValidAppName(f.app)) parts.push(`${INJECTION_APP_SQL} = '${esc(f.app)}'`);
	if (f.userName) parts.push(`user_name = '${esc(f.userName)}'`);
	if (f.agentName) parts.push(`agent_name = '${esc(f.agentName)}'`);
	if (f.fingerprint) parts.push(`has(splitByChar(',', fingerprints), '${f.fingerprint}')`);
	return parts.join(" AND ");
}

export type InjectionFinding = { rule: string; category: string; snippet?: string; fingerprint?: string };

export type InjectionEventRow = {
	eventId: string;
	occurredAt: string;
	origin: string;
	client: string;
	/** SHIELD: security per app — the app a detection was made for, or "". */
	app: string;
	source: string;
	mode: string;
	action: string;
	enforceable: boolean;
	score: number;
	rules: string[];
	categories: string[];
	tool: string;
	hookEvent: string;
	agentName: string;
	userName: string;
	hostName: string;
	sessionId: string;
	subject: string;
	llmChecked: boolean;
	findings: InjectionFinding[];
};

export type InjectionEventsReport = {
	summary: {
		events: number;
		blocked: number;
		warned: number;
		/** Block was configured, but the agent offers no way to refuse there. */
		unenforced: number;
		people: number;
		agents: number;
	};
	trend: { bucket: string; blocked: number; warned: number }[];
	byCategory: { category: string; events: number; blocked: number }[];
	bySource: { source: string; events: number; blocked: number }[];
	byClient: { client: string; origin: string; events: number; blocked: number }[];
	events: InjectionEventRow[];
	truncated: boolean;
};

const LIST_LIMIT = 200;
const EXPORT_LIMIT = 100_000;

const ROW_COLUMNS = `event_id, toString(occurred_at) AS occurred, origin, client, ${INJECTION_APP_SQL} AS app_name, source, mode, action, enforceable, score, rules,
	categories, tool, hook_event, agent_name, user_name, host_name, session_id, subject, llm_checked, findings`;

type RawRow = {
	event_id: string;
	occurred: string;
	origin: string;
	client: string;
	app_name?: string;
	source: string;
	mode: string;
	action: string;
	enforceable: number | string;
	score: string;
	rules: string;
	categories: string;
	tool: string;
	hook_event: string;
	agent_name: string;
	user_name: string;
	host_name: string;
	session_id: string;
	subject: string;
	llm_checked: number | string;
	findings: string;
};

/** Findings as reported, keeping only the fields a reviewer may see, each bounded. */
export function parseInjectionFindings(raw?: string): InjectionFinding[] {
	if (!raw) return [];
	try {
		const list = JSON.parse(raw);
		if (!Array.isArray(list)) return [];
		return list.slice(0, 50).flatMap((f) =>
			f && typeof f === "object" && typeof f.rule === "string"
				? [
						{
							rule: f.rule.slice(0, 64),
							category: typeof f.category === "string" ? f.category.slice(0, 32) : "",
							...(typeof f.snippet === "string" ? { snippet: safeForDisplay(f.snippet).slice(0, 200) } : {}),
							...(typeof f.fingerprint === "string" && FINGERPRINT.test(f.fingerprint) ? { fingerprint: f.fingerprint } : {}),
						},
					]
				: []
		);
	} catch {
		return [];
	}
}

const list = (value: string) => (value || "").split(",").filter(Boolean);
const flag = (value: number | string) => value === 1 || value === "1" || value === "true";

function toRow(r: RawRow): InjectionEventRow {
	return {
		eventId: r.event_id,
		occurredAt: r.occurred,
		origin: r.origin,
		client: r.client,
		app: r.app_name || "",
		source: r.source,
		mode: r.mode,
		action: r.action,
		enforceable: flag(r.enforceable),
		score: Number(r.score) || 0,
		rules: list(r.rules),
		categories: list(r.categories),
		tool: r.tool,
		hookEvent: r.hook_event,
		agentName: r.agent_name,
		userName: r.user_name,
		hostName: r.host_name,
		sessionId: r.session_id,
		subject: safeForDisplay(r.subject || ""),
		llmChecked: flag(r.llm_checked),
		findings: parseInjectionFindings(r.findings),
	};
}

export async function getInjectionEventsReport(
	tenantId: string,
	window: Window,
	filters: InjectionEventFilters,
	zone = "UTC"
): Promise<InjectionEventsReport> {
	const where = whereClause(tenantId, window, filters);
	const { interval, label } = bucketOf(window);
	const bucket = bucketExpression("occurred_at", interval, label, isValidTimeZone(zone) ? zone : "UTC");
	const from = `FROM ${TABLE} FINAL WHERE ${where}`;
	const [summary, trend, byCategory, bySource, byClient, events] = await Promise.all([
		readCollector<Record<string, number>>(
			`SELECT count() AS events, countIf(action = 'block') AS blocked, countIf(action = 'warn') AS warned,
				countIf(action = 'warn' AND mode = 'block') AS unenforced, uniqExactIf(user_name, user_name != '') AS people,
				uniqExactIf(agent_name, agent_name != '') AS agents ${from}`,
			tenantId
		),
		readCollector<{ bucket: string; blocked: number; warned: number }>(
			`SELECT ${bucket} AS bucket, countIf(action = 'block') AS blocked, countIf(action = 'warn') AS warned
			${from} GROUP BY bucket ORDER BY bucket`,
			tenantId
		),
		readCollector<{ category: string; events: number; blocked: number }>(
			`SELECT arrayJoin(splitByChar(',', categories)) AS category, count() AS events, countIf(action = 'block') AS blocked
			${from} AND categories != '' GROUP BY category ORDER BY events DESC LIMIT 20`,
			tenantId
		),
		readCollector<{ source: string; events: number; blocked: number }>(
			`SELECT source, count() AS events, countIf(action = 'block') AS blocked ${from} GROUP BY source ORDER BY events DESC LIMIT 20`,
			tenantId
		),
		readCollector<{ client: string; origin: string; events: number; blocked: number }>(
			`SELECT client, origin, count() AS events, countIf(action = 'block') AS blocked
			${from} GROUP BY client, origin ORDER BY events DESC LIMIT 20`,
			tenantId
		),
		readCollector<RawRow>(`SELECT ${ROW_COLUMNS} ${from} ORDER BY occurred_at DESC LIMIT ${LIST_LIMIT + 1}`, tenantId),
	]);
	const s = summary[0] || {};
	return {
		summary: {
			events: num(s.events),
			blocked: num(s.blocked),
			warned: num(s.warned),
			unenforced: num(s.unenforced),
			people: num(s.people),
			agents: num(s.agents),
		},
		trend: trend.map((t) => ({ bucket: t.bucket, blocked: num(t.blocked), warned: num(t.warned) })),
		byCategory: byCategory.map((c) => ({ category: c.category, events: num(c.events), blocked: num(c.blocked) })),
		bySource: bySource.map((c) => ({ source: c.source, events: num(c.events), blocked: num(c.blocked) })),
		byClient: byClient.map((c) => ({ client: c.client, origin: c.origin, events: num(c.events), blocked: num(c.blocked) })),
		events: events.slice(0, LIST_LIMIT).map(toRow),
		truncated: events.length > LIST_LIMIT,
	};
}

/** Totals for the Compliance overview and the Home card. */
export async function getInjectionTotals(tenantId: string, window: Window): Promise<{ events: number; blocked: number; warned: number }> {
	const [row] = await readCollector<Record<string, number>>(
		`SELECT count() AS events, countIf(action = 'block') AS blocked, countIf(action = 'warn') AS warned
		FROM ${TABLE} FINAL WHERE ${whereClause(tenantId, window, {})}`,
		tenantId
	);
	return { events: num(row?.events), blocked: num(row?.blocked), warned: num(row?.warned) };
}

const CSV_HEADER: Cell[] = [
	"Event ID",
	"Occurred (UTC)",
	"Where",
	"Agent or tool",
	"Content",
	"Mode",
	"Action",
	"Agent allows blocking",
	"Score",
	"Rules",
	"Categories",
	"Tool call",
	"Hook event",
	"Gateway agent",
	"Person",
	"Computer",
	"Session",
	"File",
	"Model checked",
	"Snippets (masked)",
	"Fingerprints",
];

/** Every matching detection, oldest first, as CSV evidence. */
export async function buildInjectionEventsCsv(tenantId: string, window: Window, filters: InjectionEventFilters): Promise<string> {
	const rows = await readCollector<RawRow>(
		`SELECT ${ROW_COLUMNS} FROM ${TABLE} FINAL WHERE ${whereClause(tenantId, window, filters)} ORDER BY occurred_at LIMIT ${EXPORT_LIMIT}`,
		tenantId
	);
	return toCsv([
		CSV_HEADER,
		...rows.map((raw) => {
			const r = toRow(raw);
			return [
				r.eventId,
				r.occurredAt,
				r.origin,
				r.client,
				r.source,
				r.mode,
				r.action,
				r.enforceable ? "yes" : "no",
				r.score.toFixed(3),
				r.rules.join("; "),
				r.categories.join("; "),
				r.tool,
				r.hookEvent,
				r.agentName,
				r.userName,
				r.hostName,
				r.sessionId,
				r.subject,
				r.llmChecked ? "yes" : "no",
				r.findings.map((f) => f.snippet || "").filter(Boolean).join(" | "),
				r.findings.map((f) => f.fingerprint || "").filter(Boolean).join("; "),
			];
		}),
	]);
}
