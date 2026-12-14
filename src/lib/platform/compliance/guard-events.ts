import getMessage from "@/constants/messages";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { bucketExpression, bucketOf, ch, num, readCollector, Window } from "@/lib/platform/collector/queries";
import { toCsv, Cell } from "@/lib/platform/collector/spend-export";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { isValidTimeZone } from "@/lib/timezone";
import { safeForDisplay, tokenFor } from "@/lib/platform/retention/sensitive";
import { appNameOf, GUARD_APP_SQL, isValidAppName } from "@/lib/security/app-identity";

// Data protection: every time a guard stopped or removed sensitive data before
// it reached a model — in a coding agent on someone's machine, or in an app
// using the SDK. The report a compliance reviewer reads, and exports as
// evidence: who, where, what kind of data, what happened, when.
//
// Of the data itself, only what a reviewer may see is held: the kind, a
// fingerprint keyed with the organisation's secret, so the same value can be
// traced across events, and the vault entry it matches. No character of the
// value is kept — not a prefix, not a last four. SHIELD: the token shown
// (`[api_key:fp_3f9c2a1b]`) is rebuilt from kind and fingerprint on read, so
// partial masks stored by older clients are never displayed or exported.

const TABLE = COLLECTOR_TABLES.guardEvents;

/**
 * What happened, in a reviewer's words. Guards say block/deny, redact, warn.
 * SHIELD: the browser extension reports in these words already, and adds
 * "warned-sent" (warned, then sent anyway with a reason) and "allowed".
 */
export const OUTCOMES = ["blocked", "redacted", "warned", "warned-sent", "allowed"] as const;
export type Outcome = (typeof OUTCOMES)[number];

// SHIELD: exported for the unified violations feed (violations-feed.ts).
export const OUTCOME_SQL = `multiIf(action IN ('block', 'deny'), 'blocked', action = 'redact', 'redacted', action = 'warn', 'warned', action = 'allow', 'allowed', action)`;

/** SHIELD: where a guard decision came from; "proxy" is the AI proxy. */
export const GUARD_SOURCES = ["coding_agent", "sdk", "extension", "proxy"] as const;
export type GuardSource = (typeof GUARD_SOURCES)[number];

/** A source as a reviewer reads it, for the report and the CSV. */
export function sourceLabel(source: string): string {
	const m = getMessage();
	if (source === "sdk") return m.GUARD_EVENTS_SOURCE_SDK;
	if (source === "coding_agent") return m.GUARD_EVENTS_SOURCE_CODING_AGENT;
	if (source === "extension") return m.GUARD_EVENTS_SOURCE_EXTENSION;
	if (source === "proxy") return m.GUARD_EVENTS_SOURCE_PROXY;
	return source;
}

export type GuardEventFilters = {
	outcome?: Outcome;
	source?: GuardSource;
	kind?: string;
	userName?: string;
	hostName?: string;
	client?: string;
	/** SHIELD: security per app — the app (service.name) the decision was made in. */
	app?: string;
	/** Events where the same value was found (a fingerprint). */
	fingerprint?: string;
};

const FINGERPRINT = /^[0-9a-f]{16}$/;
const EVENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

const SOURCES = new Set<string>(GUARD_SOURCES);

/** Filters from a request body, keeping only well-formed values. */
export function parseFilters(body: unknown): GuardEventFilters {
	const raw = (body || {}) as Record<string, unknown>;
	const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 256) : undefined);
	const outcome = OUTCOMES.find((o) => o === raw.outcome);
	const source = typeof raw.source === "string" && SOURCES.has(raw.source) ? (raw.source as GuardEventFilters["source"]) : undefined;
	const fingerprint = typeof raw.fingerprint === "string" && FINGERPRINT.test(raw.fingerprint) ? raw.fingerprint : undefined;
	return { outcome, source, kind: text(raw.kind), userName: text(raw.userName), hostName: text(raw.hostName), client: text(raw.client), app: appNameOf(raw.app) || undefined, fingerprint };
}

function whereClause(tenantId: string, window: Window, f: GuardEventFilters): string {
	const parts = [
		tenantPredicate(tenantId),
		`occurred_at >= ${ch(window.start)}`,
		`occurred_at <= ${ch(window.end)}`,
	];
	if (f.outcome) parts.push(`${OUTCOME_SQL} = '${f.outcome}'`);
	if (f.source) parts.push(`source = '${esc(f.source)}'`);
	if (f.kind) parts.push(`has(splitByChar(',', kinds), '${esc(f.kind)}')`);
	if (f.userName) parts.push(`user_name = '${esc(f.userName)}'`);
	if (f.hostName) parts.push(`host_name = '${esc(f.hostName)}'`);
	if (f.client) parts.push(`client = '${esc(f.client)}'`);
	// SHIELD: security per app — the name is checked against the service-name shape (no quote can reach here).
	if (f.app && isValidAppName(f.app)) parts.push(`${GUARD_APP_SQL} = '${esc(f.app)}'`);
	if (f.fingerprint) parts.push(`has(splitByChar(',', fingerprints), '${f.fingerprint}')`);
	return parts.join(" AND ");
}

export type GuardEventRow = {
	eventId: string;
	occurredAt: string;
	outcome: string;
	source: string;
	client: string;
	/** SHIELD: security per app — the app the decision was made in, or "". */
	app: string;
	target: string;
	kinds: string[];
	tool: string;
	userName: string;
	hostName: string;
	environment: string;
	sessionId: string;
	model: string;
	guardName: string;
	/** The file or command that was stopped, its values masked. */
	subject: string;
	/** What a reviewer may see of each value: masked, fingerprinted. */
	findings: Finding[];
	/** SHIELD: the policy version the device decided under (browser extension). */
	policyVersion: string;
	/** SHIELD: the reason a warned person gave for sending anyway. */
	overrideReason: string;
};

/** SHIELD: masked is the token; vaultRef names the vault entry the fingerprint matches (never its value). */
export type Finding = { kind: string; masked: string; fingerprint?: string; vaultRef?: { id: string; name: string } };

const vaultRefOf = (raw: unknown): Finding["vaultRef"] => {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
	return r && typeof r.id === "string" && r.id && typeof r.name === "string" ? { id: r.id.slice(0, 128), name: r.name.slice(0, 256) } : undefined;
};

export type GuardEventsReport = {
	summary: {
		events: number;
		blocked: number;
		redacted: number;
		warned: number;
		/** SHIELD: warned, then sent anyway with a reason. */
		warnedSent: number;
		/** SHIELD: checked and let through (reported only when a site asks for it). */
		allowed: number;
		people: number;
		computers: number;
		apps: number;
	};
	trend: { bucket: string; blocked: number; redacted: number; warned: number; warnedSent: number }[];
	byKind: { kind: string; events: number; blocked: number }[];
	byPerson: { userName: string; events: number; blocked: number; lastAt: string }[];
	byClient: { client: string; source: string; events: number; blocked: number }[];
	events: GuardEventRow[];
	/** More events matched than `events` holds; the export has them all. */
	truncated: boolean;
};

const LIST_LIMIT = 200;
const EXPORT_LIMIT = 100_000;

const ROW_COLUMNS = `event_id, toString(occurred_at) AS occurred, ${OUTCOME_SQL} AS outcome, source, client, ${GUARD_APP_SQL} AS app_name, target, kinds, tool,
	user_name, host_name, environment, session_id, model, guard_name, subject, findings, policy_version, override_reason`;

type RawRow = {
	event_id: string;
	occurred: string;
	outcome: string;
	source: string;
	client: string;
	app_name?: string;
	target: string;
	kinds: string;
	tool: string;
	user_name: string;
	host_name: string;
	environment: string;
	session_id: string;
	model: string;
	guard_name: string;
	subject?: string;
	findings?: string;
	policy_version?: string;
	override_reason?: string;
};

/** Findings as reported, keeping only the fields a reviewer may see. */
function parseFindings(raw?: string): Finding[] {
	if (!raw) return [];
	try {
		const list = JSON.parse(raw);
		if (!Array.isArray(list)) return [];
		return list.slice(0, 20).flatMap((f) => {
			if (!f || typeof f !== "object" || typeof f.kind !== "string") return [];
			const kind = f.kind.slice(0, 64);
			const fingerprint = typeof f.fingerprint === "string" && FINGERPRINT.test(f.fingerprint) ? f.fingerprint : undefined;
			const vaultRef = vaultRefOf(f.vaultRef);
			// The stored masked form is not shown: older clients kept part of the value in it.
			return [{ kind, masked: tokenFor(kind, fingerprint), fingerprint, ...(vaultRef ? { vaultRef } : {}) }];
		});
	} catch {
		return [];
	}
}

function toRow(r: RawRow): GuardEventRow {
	return {
		eventId: r.event_id,
		occurredAt: r.occurred,
		outcome: r.outcome,
		source: r.source,
		client: r.client,
		app: r.app_name || "",
		target: r.target,
		kinds: (r.kinds || "").split(",").filter(Boolean),
		tool: r.tool,
		userName: r.user_name,
		hostName: r.host_name,
		environment: r.environment,
		sessionId: r.session_id,
		model: r.model,
		guardName: r.guard_name,
		subject: safeForDisplay(r.subject || ""),
		findings: parseFindings(r.findings),
		policyVersion: r.policy_version || "",
		overrideReason: safeForDisplay(r.override_reason || ""),
	};
}

/** SHIELD: Command — rows each organisation-wide guard query reads per data source. */
export const GUARD_COMMAND_LIMITS = { apps: 500, recent: 50 } as const;

/**
 * SHIELD: Command — one data source's guard decisions for the
 * organisation-wide security view: counts per app and outcome, and the
 * latest events' outcome, app and kinds of data. Never a person, a computer,
 * a subject, a finding or an override reason.
 */
export function guardCommandQueries(tenantId: string, window: Window) {
	const from = `FROM ${TABLE} FINAL WHERE ${whereClause(tenantId, window, {})}`;
	return {
		byAppOutcome: `SELECT ${GUARD_APP_SQL} AS app_name, ${OUTCOME_SQL} AS outcome, count() AS events
			${from} GROUP BY app_name, outcome ORDER BY events DESC, app_name, outcome LIMIT ${GUARD_COMMAND_LIMITS.apps}`,
		recent: `SELECT event_id, toString(occurred_at) AS occurred, ${OUTCOME_SQL} AS outcome, ${GUARD_APP_SQL} AS app_name, kinds
			${from} ORDER BY occurred_at DESC, event_id LIMIT ${GUARD_COMMAND_LIMITS.recent}`,
	};
}

export async function getGuardEventsReport(
	tenantId: string,
	window: Window,
	filters: GuardEventFilters,
	zone = "UTC"
): Promise<GuardEventsReport> {
	const where = whereClause(tenantId, window, filters);
	const zoneOk = isValidTimeZone(zone) ? zone : "UTC";
	const { interval, label } = bucketOf(window);
	const bucket = bucketExpression("occurred_at", interval, label, zoneOk);
	const from = `FROM ${TABLE} FINAL WHERE ${where}`;

	const [summary, trend, byKind, byPerson, byClient, events] = await Promise.all([
		readCollector<Record<string, number>>(
			`SELECT count() AS events, countIf(${OUTCOME_SQL} = 'blocked') AS blocked, countIf(${OUTCOME_SQL} = 'redacted') AS redacted,
				countIf(${OUTCOME_SQL} = 'warned') AS warned, countIf(${OUTCOME_SQL} = 'warned-sent') AS warned_sent,
				countIf(${OUTCOME_SQL} = 'allowed') AS allowed, uniqExactIf(user_name, user_name != '') AS people,
				uniqExactIf(host_name, host_name != '') AS computers, uniqExactIf(client, source = 'sdk') AS apps ${from}`,
			tenantId
		),
		readCollector<{ bucket: string; blocked: number; redacted: number; warned: number; warned_sent: number }>(
			`SELECT ${bucket} AS bucket, countIf(${OUTCOME_SQL} = 'blocked') AS blocked, countIf(${OUTCOME_SQL} = 'redacted') AS redacted,
				countIf(${OUTCOME_SQL} = 'warned') AS warned, countIf(${OUTCOME_SQL} = 'warned-sent') AS warned_sent
				${from} GROUP BY bucket ORDER BY bucket`,
			tenantId
		),
		readCollector<{ kind: string; events: number; blocked: number }>(
			`SELECT arrayJoin(splitByChar(',', kinds)) AS kind, count() AS events, countIf(${OUTCOME_SQL} = 'blocked') AS blocked
			${from} AND kinds != '' GROUP BY kind ORDER BY events DESC LIMIT 20`,
			tenantId
		),
		readCollector<{ user_name: string; events: number; blocked: number; last_at: string }>(
			`SELECT user_name, count() AS events, countIf(${OUTCOME_SQL} = 'blocked') AS blocked, toString(max(occurred_at)) AS last_at
			${from} AND user_name != '' GROUP BY user_name ORDER BY events DESC LIMIT 20`,
			tenantId
		),
		readCollector<{ client: string; source: string; events: number; blocked: number }>(
			`SELECT client, source, count() AS events, countIf(${OUTCOME_SQL} = 'blocked') AS blocked
			${from} GROUP BY client, source ORDER BY events DESC LIMIT 20`,
			tenantId
		),
		readCollector<RawRow>(
			`SELECT ${ROW_COLUMNS} ${from} ORDER BY occurred_at DESC LIMIT ${LIST_LIMIT + 1}`,
			tenantId
		),
	]);

	const s = summary[0] || {};
	return {
		summary: {
			events: num(s.events),
			blocked: num(s.blocked),
			redacted: num(s.redacted),
			warned: num(s.warned),
			warnedSent: num(s.warned_sent),
			allowed: num(s.allowed),
			people: num(s.people),
			computers: num(s.computers),
			apps: num(s.apps),
		},
		trend: trend.map((t) => ({
			bucket: t.bucket,
			blocked: num(t.blocked),
			redacted: num(t.redacted),
			warned: num(t.warned),
			warnedSent: num(t.warned_sent),
		})),
		byKind: byKind.map((k) => ({ kind: k.kind, events: num(k.events), blocked: num(k.blocked) })),
		byPerson: byPerson.map((p) => ({ userName: p.user_name, events: num(p.events), blocked: num(p.blocked), lastAt: p.last_at })),
		byClient: byClient.map((c) => ({ client: c.client, source: c.source, events: num(c.events), blocked: num(c.blocked) })),
		events: events.slice(0, LIST_LIMIT).map(toRow),
		truncated: events.length > LIST_LIMIT,
	};
}

const csvHeader = (): Cell[] => [
	"Event ID",
	"Occurred (UTC)",
	"Outcome",
	"Source",
	"Tool or app",
	"What was checked",
	"Kinds of data",
	"Tool call",
	"Person",
	"Computer",
	"Environment",
	"Session",
	"Model",
	"Guard",
	"File or command",
	getMessage().GUARD_EVENTS_CSV_VALUES_FOUND,
	"Fingerprints",
	getMessage().GUARD_EVENTS_CSV_POLICY_VERSION,
	getMessage().GUARD_EVENTS_CSV_OVERRIDE_REASON,
];

/** Every matching event, oldest first, as CSV evidence. */
export async function buildGuardEventsCsv(tenantId: string, window: Window, filters: GuardEventFilters): Promise<string> {
	const rows = await readCollector<RawRow>(
		`SELECT ${ROW_COLUMNS} FROM ${TABLE} FINAL WHERE ${whereClause(tenantId, window, filters)}
		ORDER BY occurred_at LIMIT ${EXPORT_LIMIT}`,
		tenantId
	);
	return toCsv([
		csvHeader(),
		...rows.map((r) => [
			r.event_id,
			r.occurred,
			r.outcome,
			sourceLabel(r.source),
			r.client,
			r.target,
			(r.kinds || "").split(",").filter(Boolean).join("; "),
			r.tool,
			r.user_name,
			r.host_name,
			r.environment,
			r.session_id,
			r.model,
			r.guard_name,
			safeForDisplay(r.subject || ""),
			parseFindings(r.findings).map((f) => (f.vaultRef ? `${f.masked} (${getMessage().CREDENTIAL_VAULT_REF_CSV(f.vaultRef.name)})` : f.masked)).join("; "),
			parseFindings(r.findings).map((f) => f.fingerprint || "").filter(Boolean).join("; "),
			r.policy_version || "",
			safeForDisplay(r.override_reason || ""),
		]),
	]);
}

export type FingerprintHistory = {
	fingerprint: string;
	kind: string;
	masked: string;
	vaultRef?: Finding["vaultRef"];
	events: number;
	blocked: number;
	people: string[];
	computers: string[];
	firstSeen: string;
	lastSeen: string;
};

export type GuardEventDetail = {
	event: GuardEventRow;
	/** Every time each value in this event was found, across all time. */
	fingerprints: FingerprintHistory[];
	/** Other events in the same session. */
	session: GuardEventRow[];
	/** The same person's other recent events. */
	person: GuardEventRow[];
};

/** One event, and what a reviewer needs around it. */
export async function getGuardEventDetail(tenantId: string, eventId: string): Promise<GuardEventDetail | null> {
	if (!EVENT_ID.test(eventId)) return null;
	const t = tenantPredicate(tenantId);
	const [found] = await readCollector<RawRow>(
		`SELECT ${ROW_COLUMNS} FROM ${TABLE} FINAL WHERE ${t} AND event_id = '${eventId}' LIMIT 1`,
		tenantId
	);
	if (!found) return null;
	const event = toRow(found);

	const prints = event.findings.filter((f) => f.fingerprint);
	const fingerprintList = prints.map((f) => `'${f.fingerprint}'`).join(", ");
	const [history, session, person] = await Promise.all([
		prints.length
			? readCollector<{ fp: string; events: number; blocked: number; people: string[]; computers: string[]; first_seen: string; last_seen: string }>(
					`SELECT fp, count() AS events, countIf(${OUTCOME_SQL} = 'blocked') AS blocked,
						groupUniqArrayIf(20)(user_name, user_name != '') AS people, groupUniqArrayIf(20)(host_name, host_name != '') AS computers,
						toString(min(occurred_at)) AS first_seen, toString(max(occurred_at)) AS last_seen
					FROM ${TABLE} FINAL ARRAY JOIN splitByChar(',', fingerprints) AS fp
					WHERE ${t} AND fp IN (${fingerprintList}) GROUP BY fp`,
					tenantId
				)
			: Promise.resolve([]),
		event.sessionId
			? readCollector<RawRow>(
					`SELECT ${ROW_COLUMNS} FROM ${TABLE} FINAL WHERE ${t} AND session_id = '${esc(event.sessionId)}' AND event_id != '${eventId}'
					ORDER BY occurred_at DESC LIMIT 50`,
					tenantId
				)
			: Promise.resolve([]),
		event.userName
			? readCollector<RawRow>(
					`SELECT ${ROW_COLUMNS} FROM ${TABLE} FINAL WHERE ${t} AND user_name = '${esc(event.userName)}' AND event_id != '${eventId}'
					AND occurred_at >= now() - INTERVAL 90 DAY ORDER BY occurred_at DESC LIMIT 25`,
					tenantId
				)
			: Promise.resolve([]),
	]);

	return {
		event,
		fingerprints: prints.map((f) => {
			const h = history.find((row) => row.fp === f.fingerprint);
			return {
				fingerprint: f.fingerprint as string,
				kind: f.kind,
				masked: f.masked,
				...(f.vaultRef ? { vaultRef: f.vaultRef } : {}),
				events: num(h?.events),
				blocked: num(h?.blocked),
				people: h?.people || [],
				computers: h?.computers || [],
				firstSeen: h?.first_seen || event.occurredAt,
				lastSeen: h?.last_seen || event.occurredAt,
			};
		}),
		session: session.map(toRow),
		person: person.map(toRow),
	};
}
