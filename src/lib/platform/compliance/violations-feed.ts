import getMessage from "@/constants/messages";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { bucketExpression, bucketOf, ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { parseFeedRowId, type FeedRowId } from "@/lib/platform/compliance/feed-ids";
import { DEFAULT_SEVERITY, type InspectionSeverity, type SensitiveEntity } from "@/lib/platform/connectors/inspection/types";
import { OUTCOME_SQL as GUARD_OUTCOME_SQL } from "@/lib/platform/compliance/guard-events";
import { parseInjectionFindings, type InjectionFinding } from "@/lib/platform/compliance/injection-events";
import { allows } from "@/lib/rbac/permissions";
import { isValidTimeZone } from "@/lib/timezone";
import { safeForDisplay, tokenFor } from "@/lib/platform/retention/sensitive";

// SHIELD: unified violations — Compliance → Policies → Violations.
//
// One feed for every enforcement outcome, whichever part of Shield360 decided
// it: sensitive data and AI-tool decisions from the browser extension, the AI
// proxy, coding-agent hooks and the SDK (shield360_guard_events), sequence-
// policy violations (shield360_policy_violations) and prompt-injection
// detections (shield360_injection_events).
//
// Each source is read with its own tenant predicate, exactly as its own page
// reads it, and only for the categories the caller may see. Aggregates are one
// UNION ALL across the permitted sources; the list is a keyset page read from
// each source (ordered by its sort key, occurred_at then event_id) and merged
// here, so a page costs at most `limit + 1` rows per source whatever the range.
//
// Nothing here reads a raw value: guard events and detections only ever hold
// masked forms and fingerprints, and the feed passes on no more than that.

// SHIELD: collector protection — decoy credentials touched (canary) and collector rules.
export const FEED_CATEGORIES = ["sensitive_data", "ai_tool", "unapproved_model", "sequence", "prompt_injection", "canary", "collector_rule"] as const;
export type FeedCategory = (typeof FEED_CATEGORIES)[number];

export const FEED_OUTCOMES = ["blocked", "masked", "warned", "sent_anyway", "not_enforceable", "allowed"] as const;
export type FeedOutcome = (typeof FEED_OUTCOMES)[number];

export const FEED_CHANNELS = ["browser_extension", "ai_proxy", "coding_agent", "sdk", "gateway_agent", "scan"] as const;
export type FeedChannel = (typeof FEED_CHANNELS)[number];

/** The scale the Policies screens already use (SeverityBadge). */
export const FEED_SEVERITIES = ["critical", "warning", "info"] as const;
export type FeedSeverity = (typeof FEED_SEVERITIES)[number];

export type FeedFilters = {
	category?: FeedCategory;
	outcome?: FeedOutcome;
	channel?: FeedChannel;
	severity?: FeedSeverity;
	person?: string;
	kind?: string;
	/** A sequence policy's id; narrows the feed to sequence violations. */
	policyId?: string;
};

export type FeedDetailRef = { kind: "guard_event" | "sequence_violation" | "injection_event"; id: string };

export type FeedRow = {
	/** Unique across sources: `<source>:<event id>`. */
	id: string;
	eventId: string;
	occurredAt: string;
	category: FeedCategory;
	outcome: FeedOutcome;
	channel: FeedChannel | string;
	severity: FeedSeverity;
	/** The coding agent, AI site, model API, app or gateway that was involved. */
	tool: string;
	person: string;
	host: string;
	/** Gateway agents act for nobody in particular; their name, when there is one. */
	agent: string;
	/** Kinds of data (sensitive data) or kinds of attack (prompt injection). */
	kinds: string[];
	policyId: string;
	policyName: string;
	policyVersion: string;
	/** Masked: a file or command, the policy's message, a snippet. Never a raw value. */
	summary: string;
	/** Sent anyway: the reason the person gave. */
	reason: string;
	detailRef: FeedDetailRef;
	/** A detection has no detail route; what its sheet shows travels with the row. */
	injection?: {
		score: number;
		rules: string[];
		source: string;
		tool: string;
		hookEvent: string;
		llmChecked: boolean;
		sessionId: string;
		findings: InjectionFinding[];
	};
};

export type FeedCounts = {
	total: number;
	blocked: number;
	masked: number;
	warned: number;
	sentAnyway: number;
	notEnforceable: number;
	allowed: number;
};

export type FeedSummary = FeedCounts & {
	/** Everything but "allowed": the Violations card. */
	violations: number;
	people: number;
};

export type FeedReport = {
	summary: FeedSummary;
	byCategory: ({ category: FeedCategory } & FeedCounts)[];
	byPolicy: { policyId: string; policyName: string; violations: number }[];
	trend: { bucket: string; blocked: number; masked: number; warned: number; sentAnyway: number; notEnforceable: number }[];
	rows: FeedRow[];
	nextCursor: string | null;
	/** The categories this caller may see, and those their role hides. */
	categories: FeedCategory[];
	hidden: FeedCategory[];
};

export type FeedPage = { rows: FeedRow[]; nextCursor: string | null; categories: FeedCategory[]; hidden: FeedCategory[] };

// ---------------------------------------------------------------- permissions

/**
 * Which categories a caller may see. The feed's route already requires the
 * Violations tab's own permission (policies.read), which covers sequence
 * violations; every other category also needs the permission its own page
 * requires, so the feed never shows more than those pages would.
 */
export const CATEGORY_ACCESS: Record<FeedCategory, string> = {
	sensitive_data: "compliance.dataprotection.view",
	ai_tool: "compliance.dataprotection.view",
	unapproved_model: "compliance.dataprotection.view",
	sequence: "policies.read",
	prompt_injection: "compliance.injection.view",
	canary: "compliance.dataprotection.view",
	collector_rule: "compliance.dataprotection.view",
};

export function allowedFeedCategories(grants: Iterable<string>): FeedCategory[] {
	const list = Array.from(grants);
	return FEED_CATEGORIES.filter((c) => allows(list, CATEGORY_ACCESS[c]));
}

// ---------------------------------------------------------------- input

export const FEED_PAGE_DEFAULT = 50;
export const FEED_PAGE_MAX = 200;

const TOKEN = /^[a-z0-9_.-]{1,64}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;
const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/;

type Cursor = { t: string; id: string };

export function encodeCursor(c: Cursor): string {
	return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}

export function decodeCursor(raw: string): Cursor | null {
	if (raw.length > 600) return null;
	try {
		const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
		if (!c || typeof c.t !== "string" || typeof c.id !== "string") return null;
		if (!STAMP.test(c.t) || !c.id || c.id.length > 256 || CONTROL.test(c.id)) return null;
		return { t: c.t, id: c.id };
	} catch {
		return null;
	}
}

export type FeedInput = { filters: FeedFilters; cursor: Cursor | null; limit: number };

/**
 * Filters, cursor and page size from a request body. A value that is present
 * but not one the feed knows is an error, not silently dropped: a caller who
 * asked for "blocked" must not be shown everything.
 */
export function parseFeedInput(body: unknown): [string | null, FeedInput | null] {
	const raw = (body || {}) as Record<string, unknown>;
	const given = (k: string) => raw[k] !== undefined && raw[k] !== null && raw[k] !== "";
	const bad = (k: string) => [getMessage().UNIFIED_VIOLATIONS_INVALID_FILTER(k), null] as [string, null];
	const oneOf = <T extends string>(k: string, list: readonly T[]): T | undefined | null => {
		if (!given(k)) return undefined;
		return list.find((v) => v === raw[k]) ?? null;
	};
	const filters: FeedFilters = {};
	for (const [k, list] of [
		["category", FEED_CATEGORIES],
		["outcome", FEED_OUTCOMES],
		["channel", FEED_CHANNELS],
		["severity", FEED_SEVERITIES],
	] as const) {
		const v = oneOf(k, list as readonly string[]);
		if (v === null) return bad(k);
		if (v) (filters as Record<string, string>)[k] = v;
	}
	if (given("person")) {
		const v = raw.person;
		if (typeof v !== "string" || !v.trim() || v.length > 200 || CONTROL.test(v)) return bad("person");
		filters.person = v.trim();
	}
	for (const k of ["kind", "policyId"] as const) {
		if (!given(k)) continue;
		const v = raw[k];
		if (typeof v !== "string" || !TOKEN.test(v)) return bad(k);
		filters[k] = v;
	}
	let cursor: Cursor | null = null;
	if (given("cursor")) {
		cursor = typeof raw.cursor === "string" ? decodeCursor(raw.cursor) : null;
		if (!cursor) return bad("cursor");
	}
	let limit = FEED_PAGE_DEFAULT;
	if (given("limit")) {
		const n = Number(raw.limit);
		if (!Number.isInteger(n) || n < 1 || n > FEED_PAGE_MAX) return bad("limit");
		limit = n;
	}
	return [null, { filters, cursor, limit }];
}

// ---------------------------------------------------------------- severity

// Guard kinds are the detectors' own names; map them to the inspection
// entities whose default severity (connectors/inspection/types.ts) applies.
const GUARD_KIND_ENTITY: Record<string, SensitiveEntity> = {
	ssn: "national_id",
	"credit-card": "payment_card",
	payment_card: "payment_card",
	cloud_credential: "credential",
	sensitive_file: "credential",
	"env-secret": "credential",
	password: "credential",
	api_key: "api_key",
	private_key: "private_key",
	"private-key": "private_key",
	connection_string: "credential",
	"connection-string": "credential",
	"bearer-token": "credential",
	"aws-access-key": "credential",
	"openai-api-key": "api_key",
	"anthropic-api-key": "api_key",
	"github-token": "api_key",
	"phone-us": "phone",
	email: "email",
	jwt: "jwt",
};

const TO_FEED: Record<InspectionSeverity, FeedSeverity> = { critical: "critical", high: "warning", medium: "warning", low: "info" };

/** A guard kind's severity on the feed's scale; unknown kinds are informational. */
export function guardKindSeverity(kind: string): FeedSeverity {
	if (kind === "instruction-override") return "critical";
	const entity = GUARD_KIND_ENTITY[kind] || (kind in DEFAULT_SEVERITY ? (kind as SensitiveEntity) : undefined);
	return entity ? TO_FEED[DEFAULT_SEVERITY[entity]] : "info";
}

const KNOWN_KINDS = Array.from(new Set(["instruction-override", ...Object.keys(GUARD_KIND_ENTITY), ...Object.keys(DEFAULT_SEVERITY)]));
const kindsAt = (s: FeedSeverity) => KNOWN_KINDS.filter((k) => guardKindSeverity(k) === s);
const sqlList = (items: string[]) => `[${items.map((i) => `'${esc(i)}'`).join(", ")}]`;

/** AI-tool decisions are about a site, not data: they rank as warnings. Detections are critical. */
export const AI_TOOL_SEVERITY: FeedSeverity = "warning";
export const INJECTION_SEVERITY: FeedSeverity = "critical";

// ---------------------------------------------------------------- sources

type Raw = Record<string, string | number>;

type Source = {
	key: "guard" | "sequence" | "injection";
	table: string;
	categories: readonly FeedCategory[];
	/** What this source can produce; a filter for anything else skips it without a query. */
	outcomes: readonly FeedOutcome[];
	channels: readonly FeedChannel[];
	categorySql: string;
	outcomeSql: string;
	channelSql: string;
	severitySql: string;
	/** Null: this source has nothing a kind or policy filter could match. */
	kindSql: ((kind: string) => string) | null;
	policySql: ((policyId: string) => string) | null;
	columns: string;
	toRow: (r: Raw) => FeedRow;
};

const s = (r: Raw, k: string) => String(r[k] ?? "");
const list = (v: string) => (v || "").split(",").filter(Boolean);
const flag = (v: string | number | undefined) => v === 1 || v === "1" || v === "true";

// SHIELD: company AI accounts only — a personal or other organisation's AI account counts as an AI-tool decision.
const GUARD_AI_TOOL = `(guard_name IN ('ai-tools', 'ai-accounts') OR target = 'site')`;
// SHIELD: a request to a model or provider outside the approved list.
const GUARD_UNAPPROVED_MODEL = `(guard_name = 'approved-models')`;
// SHIELD: collector protection — decoys touched and collector-rule matches.
const GUARD_CANARY = `(guard_name = 'canary')`;
const GUARD_COLLECTOR_RULE = `(guard_name = 'collector-rule')`;

/**
 * Tokens only, as the Data protection table shows them. SHIELD: rebuilt from
 * kind and fingerprint, so a partial mask an older client stored is not shown.
 */
function maskedSummary(raw: string): string {
	try {
		const findings = JSON.parse(raw || "[]");
		if (!Array.isArray(findings)) return "";
		return findings
			.filter((f) => f && typeof f.kind === "string")
			.slice(0, 3)
			.map((f) => tokenFor(String(f.kind).slice(0, 40), typeof f.fingerprint === "string" ? f.fingerprint : ""))
			.join(", ");
	} catch {
		return "";
	}
}

const outcomeOf = (v: string): FeedOutcome => (FEED_OUTCOMES as readonly string[]).includes(v) ? (v as FeedOutcome) : "warned";
const severityOf = (v: string): FeedSeverity => (FEED_SEVERITIES as readonly string[]).includes(v) ? (v as FeedSeverity) : "info";
const categoryOf = (v: string, fallback: FeedCategory): FeedCategory => (FEED_CATEGORIES as readonly string[]).includes(v) ? (v as FeedCategory) : fallback;

export const SOURCES: Source[] = [
	{
		key: "guard",
		table: COLLECTOR_TABLES.guardEvents,
		categories: ["sensitive_data", "ai_tool", "unapproved_model", "canary", "collector_rule"],
		outcomes: ["blocked", "masked", "warned", "sent_anyway", "allowed"],
		channels: ["browser_extension", "ai_proxy", "coding_agent", "sdk"],
		categorySql: `multiIf(${GUARD_CANARY}, 'canary', ${GUARD_COLLECTOR_RULE}, 'collector_rule', ${GUARD_UNAPPROVED_MODEL}, 'unapproved_model', ${GUARD_AI_TOOL}, 'ai_tool', 'sensitive_data')`,
		outcomeSql: `transform(${GUARD_OUTCOME_SQL}, ['blocked', 'redacted', 'warned', 'warned-sent', 'allowed'], ['blocked', 'masked', 'warned', 'sent_anyway', 'allowed'], 'warned')`,
		channelSql: `transform(source, ['extension', 'proxy', 'coding_agent', 'sdk'], ['browser_extension', 'ai_proxy', 'coding_agent', 'sdk'], source)`,
		severitySql: `multiIf(${GUARD_CANARY}, 'critical', ${GUARD_COLLECTOR_RULE}, if(${GUARD_OUTCOME_SQL} = 'blocked', 'critical', 'warning'), ${GUARD_UNAPPROVED_MODEL}, '${AI_TOOL_SEVERITY}', ${GUARD_AI_TOOL}, '${AI_TOOL_SEVERITY}', hasAny(splitByChar(',', kinds), ${sqlList(kindsAt("critical"))}), 'critical', hasAny(splitByChar(',', kinds), ${sqlList(kindsAt("warning"))}), 'warning', 'info')`,
		kindSql: (kind) => `has(splitByChar(',', kinds), '${esc(kind)}')`,
		policySql: null,
		columns: `client, target, kinds, user_name, host_name, subject, findings, model, policy_version, override_reason`,
		toRow: (r) => {
			const eventId = s(r, "event_id");
			return {
				id: `guard:${eventId}`,
				eventId,
				occurredAt: s(r, "occurred"),
				category: categoryOf(s(r, "u_category"), "sensitive_data"),
				outcome: outcomeOf(s(r, "u_outcome")),
				channel: s(r, "u_channel"),
				severity: severityOf(s(r, "u_severity")),
				tool: s(r, "client"),
				person: s(r, "user_name"),
				host: s(r, "host_name"),
				agent: "",
				kinds: list(s(r, "kinds")),
				policyId: "",
				policyName: "",
				policyVersion: s(r, "policy_version"),
				// An unapproved-model decision is about the model; it carries no findings.
				summary: (safeForDisplay(s(r, "subject")) || (s(r, "u_category") === "unapproved_model" ? s(r, "model") : maskedSummary(s(r, "findings")))).slice(0, 300),
				reason: s(r, "override_reason").slice(0, 300),
				detailRef: { kind: "guard_event", id: eventId },
			};
		},
	},
	{
		key: "sequence",
		table: COLLECTOR_TABLES.policyViolations,
		categories: ["sequence"],
		outcomes: ["blocked", "warned", "not_enforceable"],
		channels: ["coding_agent", "gateway_agent", "scan"],
		categorySql: `'sequence'`,
		// Warn where block was asked for is "block not enforceable", as the
		// Violations tab has always counted it (action != block AND mode = block).
		outcomeSql: `multiIf(action = 'block', 'blocked', mode = 'block', 'not_enforceable', 'warned')`,
		channelSql: `transform(origin, ['coding_agent', 'gateway', 'scan'], ['coding_agent', 'gateway_agent', 'scan'], origin)`,
		severitySql: `multiIf(severity = 'critical', 'critical', severity = 'info', 'info', 'warning')`,
		kindSql: null,
		policySql: (policyId) => `policy_id = '${esc(policyId)}'`,
		columns: `client, policy_id, policy_name, message, trigger_tool, agent_name, user_name, host_name`,
		toRow: (r) => {
			const eventId = s(r, "event_id");
			return {
				id: `sequence:${eventId}`,
				eventId,
				occurredAt: s(r, "occurred"),
				category: "sequence",
				outcome: outcomeOf(s(r, "u_outcome")),
				channel: s(r, "u_channel"),
				severity: severityOf(s(r, "u_severity")),
				tool: s(r, "client"),
				person: s(r, "user_name"),
				host: s(r, "host_name"),
				agent: s(r, "agent_name"),
				kinds: [],
				policyId: s(r, "policy_id"),
				policyName: s(r, "policy_name"),
				policyVersion: "",
				summary: [s(r, "message"), s(r, "trigger_tool")].filter(Boolean).join(" · ").slice(0, 300),
				reason: "",
				detailRef: { kind: "sequence_violation", id: eventId },
			};
		},
	},
	{
		key: "injection",
		table: COLLECTOR_TABLES.injectionEvents,
		categories: ["prompt_injection"],
		outcomes: ["blocked", "warned", "not_enforceable"],
		// SHIELD: the guard check API's detections are an app's (sdk).
		channels: ["coding_agent", "gateway_agent", "sdk"],
		categorySql: `'prompt_injection'`,
		outcomeSql: `multiIf(action = 'block', 'blocked', mode = 'block', 'not_enforceable', 'warned')`,
		channelSql: `multiIf(origin = 'gateway', 'gateway_agent', origin = 'api', 'sdk', 'coding_agent')`,
		severitySql: `'${INJECTION_SEVERITY}'`,
		kindSql: (kind) => `has(splitByChar(',', categories), '${esc(kind)}')`,
		policySql: null,
		columns: `client, source, score, rules, categories, tool, hook_event, agent_name, user_name, host_name, session_id, subject, llm_checked, findings`,
		toRow: (r) => {
			const eventId = s(r, "event_id");
			const findings = parseInjectionFindings(s(r, "findings"));
			return {
				id: `injection:${eventId}`,
				eventId,
				occurredAt: s(r, "occurred"),
				category: "prompt_injection",
				outcome: outcomeOf(s(r, "u_outcome")),
				channel: s(r, "u_channel"),
				severity: severityOf(s(r, "u_severity")),
				tool: s(r, "client"),
				person: s(r, "user_name"),
				host: s(r, "host_name"),
				agent: s(r, "agent_name"),
				kinds: list(s(r, "categories")),
				policyId: "",
				policyName: "",
				policyVersion: "",
				summary: safeForDisplay(s(r, "subject") || findings.map((f) => f.snippet || "").filter(Boolean).slice(0, 2).join(" | ")).slice(0, 300),
				reason: "",
				detailRef: { kind: "injection_event", id: eventId },
				injection: {
					score: Number(r.score) || 0,
					rules: list(s(r, "rules")),
					source: s(r, "source"),
					tool: s(r, "tool"),
					hookEvent: s(r, "hook_event"),
					llmChecked: flag(r.llm_checked),
					sessionId: s(r, "session_id"),
					findings,
				},
			};
		},
	},
];

/**
 * The WHERE clause for one source, or null when the filters or the caller's
 * categories leave nothing to read there.
 */
export function sourceWhere(source: Source, tenantId: string, window: Window, f: FeedFilters, allowed: readonly FeedCategory[]): string | null {
	const categories = source.categories.filter((c) => allowed.includes(c) && (!f.category || f.category === c));
	if (!categories.length) return null;
	if (f.outcome && !source.outcomes.includes(f.outcome)) return null;
	if (f.channel && !source.channels.includes(f.channel)) return null;
	if (f.kind && !source.kindSql) return null;
	if (f.policyId && !source.policySql) return null;
	const parts = [tenantPredicate(tenantId), `occurred_at >= ${ch(window.start)}`, `occurred_at <= ${ch(window.end)}`];
	if (categories.length < source.categories.length) parts.push(`${source.categorySql} IN (${categories.map((c) => `'${c}'`).join(", ")})`);
	if (f.outcome) parts.push(`${source.outcomeSql} = '${f.outcome}'`);
	if (f.channel) parts.push(`${source.channelSql} = '${f.channel}'`);
	if (f.severity) parts.push(`${source.severitySql} = '${f.severity}'`);
	if (f.person) parts.push(`user_name = '${esc(f.person)}'`);
	if (f.kind && source.kindSql) parts.push(source.kindSql(f.kind));
	if (f.policyId && source.policySql) parts.push(source.policySql(f.policyId));
	return parts.join(" AND ");
}

type Plan = { source: Source; where: string }[];

function plan(tenantId: string, window: Window, f: FeedFilters, allowed: readonly FeedCategory[]): Plan {
	return SOURCES.flatMap((source) => {
		const where = sourceWhere(source, tenantId, window, f, allowed);
		return where ? [{ source, where }] : [];
	});
}

/** Newest first; ties broken by event id, as each source's sort key does. */
export function compareRows(a: Pick<FeedRow, "occurredAt" | "eventId">, b: Pick<FeedRow, "occurredAt" | "eventId">): number {
	if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? 1 : -1;
	if (a.eventId !== b.eventId) return a.eventId < b.eventId ? 1 : -1;
	return 0;
}

/** Merges each source's newest-first page into one page and the cursor after it. */
export function mergePages(pages: FeedRow[][], limit: number): { rows: FeedRow[]; nextCursor: string | null } {
	const merged = pages.flat().sort(compareRows);
	const rows = merged.slice(0, limit);
	const last = rows[rows.length - 1];
	return { rows, nextCursor: merged.length > limit && last ? encodeCursor({ t: last.occurredAt, id: last.eventId }) : null };
}

async function readPage(tenantId: string, p: Plan, cursor: Cursor | null, limit: number): Promise<{ rows: FeedRow[]; nextCursor: string | null }> {
	const after = cursor ? ` AND (occurred_at, event_id) < (toDateTime64('${cursor.t}', 3), '${esc(cursor.id)}')` : "";
	const pages = await Promise.all(
		p.map(async ({ source, where }) => {
			const rows = await readCollector<Raw>(
				`SELECT event_id, toString(occurred_at) AS occurred, ${source.categorySql} AS u_category, ${source.outcomeSql} AS u_outcome,
					${source.channelSql} AS u_channel, ${source.severitySql} AS u_severity, ${source.columns}
				FROM ${source.table} FINAL WHERE ${where}${after} ORDER BY occurred_at DESC, event_id DESC LIMIT ${limit + 1}`,
				tenantId
			);
			return rows.map(source.toRow);
		})
	);
	return mergePages(pages, limit);
}

// SHIELD: exported for compliance per app (governance/app-compliance/queries.ts).
export const COUNTS_SQL = `count() AS total, countIf(o = 'blocked') AS blocked, countIf(o = 'masked') AS masked, countIf(o = 'warned') AS warned,
	countIf(o = 'sent_anyway') AS sent_anyway, countIf(o = 'not_enforceable') AS not_enforceable, countIf(o = 'allowed') AS allowed`;

export const countsOf = (r: Raw | undefined): FeedCounts => ({
	total: num(r?.total),
	blocked: num(r?.blocked),
	masked: num(r?.masked),
	warned: num(r?.warned),
	sentAnyway: num(r?.sent_anyway),
	notEnforceable: num(r?.not_enforceable),
	allowed: num(r?.allowed),
});

/** One page of the feed (a "load more"). */
export async function getViolationFeedPage(tenantId: string, window: Window, input: FeedInput, allowed: readonly FeedCategory[]): Promise<FeedPage> {
	const categories = FEED_CATEGORIES.filter((c) => allowed.includes(c));
	const hidden = FEED_CATEGORIES.filter((c) => !allowed.includes(c));
	const p = plan(tenantId, window, input.filters, categories);
	if (!p.length) return { rows: [], nextCursor: null, categories, hidden };
	return { ...(await readPage(tenantId, p, input.cursor, input.limit)), categories, hidden };
}

/** The first page with the cards, the trend and the filter options. */
export async function getViolationFeed(
	tenantId: string,
	window: Window,
	input: FeedInput,
	allowed: readonly FeedCategory[],
	zone = "UTC"
): Promise<FeedReport> {
	const categories = FEED_CATEGORIES.filter((c) => allowed.includes(c));
	const hidden = FEED_CATEGORIES.filter((c) => !allowed.includes(c));
	const p = plan(tenantId, window, input.filters, categories);
	const empty: FeedCounts = { total: 0, blocked: 0, masked: 0, warned: 0, sentAnyway: 0, notEnforceable: 0, allowed: 0 };
	if (!p.length) {
		return { summary: { ...empty, violations: 0, people: 0 }, byCategory: [], byPolicy: [], trend: [], rows: [], nextCursor: null, categories, hidden };
	}
	const { interval, label } = bucketOf(window);
	const bucket = bucketExpression("occurred_at", interval, label, isValidTimeZone(zone) ? zone : "UTC");
	const union = (select: (source: Source) => string) =>
		p.map(({ source, where }) => `SELECT ${select(source)} FROM ${source.table} FINAL WHERE ${where}`).join(" UNION ALL ");
	const sequence = p.find((x) => x.source.key === "sequence");

	const [byCategory, people, trend, byPolicy, page] = await Promise.all([
		readCollector<Raw>(`SELECT c, ${COUNTS_SQL} FROM (${union((src) => `${src.categorySql} AS c, ${src.outcomeSql} AS o`)}) GROUP BY c`, tenantId),
		readCollector<Raw>(`SELECT uniqExactIf(u, u != '') AS people FROM (${union(() => `user_name AS u`)})`, tenantId),
		readCollector<Raw>(
			`SELECT b AS bucket, ${COUNTS_SQL} FROM (${union((src) => `${bucket} AS b, ${src.outcomeSql} AS o`)}) GROUP BY b ORDER BY b`,
			tenantId
		),
		sequence
			? readCollector<Raw>(
					`SELECT policy_id, any(policy_name) AS policy_name, count() AS violations FROM ${sequence.source.table} FINAL WHERE ${sequence.where}
					GROUP BY policy_id ORDER BY violations DESC LIMIT 50`,
					tenantId
				)
			: Promise.resolve([] as Raw[]),
		readPage(tenantId, p, input.cursor, input.limit),
	]);

	const perCategory = byCategory.map((r) => ({ category: categoryOf(s(r, "c"), "sensitive_data"), ...countsOf(r) }));
	const totals = perCategory.reduce<FeedCounts>(
		(acc, c) => ({
			total: acc.total + c.total,
			blocked: acc.blocked + c.blocked,
			masked: acc.masked + c.masked,
			warned: acc.warned + c.warned,
			sentAnyway: acc.sentAnyway + c.sentAnyway,
			notEnforceable: acc.notEnforceable + c.notEnforceable,
			allowed: acc.allowed + c.allowed,
		}),
		empty
	);
	return {
		summary: { ...totals, violations: totals.total - totals.allowed, people: num(people[0]?.people) },
		byCategory: FEED_CATEGORIES.flatMap((c) => perCategory.filter((x) => x.category === c)),
		byPolicy: byPolicy.map((r) => ({ policyId: s(r, "policy_id"), policyName: s(r, "policy_name"), violations: num(r.violations) })),
		trend: trend.map((r) => {
			const c = countsOf(r);
			return { bucket: s(r, "bucket"), blocked: c.blocked, masked: c.masked, warned: c.warned, sentAnyway: c.sentAnyway, notEnforceable: c.notEnforceable };
		}),
		rows: page.rows,
		nextCursor: page.nextCursor,
		categories,
		hidden,
	};
}

// ---------------------------------------------------------------- by id

// SHIELD: security cases — feed rows read back by their ids, so a case's
// evidence (and who it is about) comes from the stored record, never from
// what a request says about it. Each source is read with its own tenant
// predicate, as the feed reads it, and only for the categories the caller may
// see: an id from another environment, or of a category the caller's role
// hides, is simply not found.

export const FEED_ROWS_BY_ID_MAX = 100;

/** The feed rows with these ids in this tenant, by row id ("guard:<event id>"). Ids not found are absent. */
export async function readFeedRowsByIds(tenantId: string, ids: readonly string[], allowed: readonly FeedCategory[]): Promise<Map<string, FeedRow>> {
	const wanted = ids.map(parseFeedRowId).filter((r): r is FeedRowId => !!r).slice(0, FEED_ROWS_BY_ID_MAX);
	const out = new Map<string, FeedRow>();
	await Promise.all(
		SOURCES.map(async (source) => {
			const eventIds = Array.from(new Set(wanted.filter((w) => w.source === source.key).map((w) => w.eventId)));
			const categories = source.categories.filter((c) => allowed.includes(c));
			if (!eventIds.length || !categories.length) return;
			const parts = [tenantPredicate(tenantId), `event_id IN (${eventIds.map((e) => `'${esc(e)}'`).join(", ")})`];
			if (categories.length < source.categories.length) parts.push(`${source.categorySql} IN (${categories.map((c) => `'${c}'`).join(", ")})`);
			const rows = await readCollector<Raw>(
				`SELECT event_id, toString(occurred_at) AS occurred, ${source.categorySql} AS u_category, ${source.outcomeSql} AS u_outcome,
					${source.channelSql} AS u_channel, ${source.severitySql} AS u_severity, ${source.columns}
				FROM ${source.table} FINAL WHERE ${parts.join(" AND ")} LIMIT ${eventIds.length}`,
				tenantId
			);
			for (const r of rows) {
				const row = source.toRow(r);
				if (eventIds.includes(row.eventId)) out.set(row.id, row);
			}
		})
	);
	return out;
}
