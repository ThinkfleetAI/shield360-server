import getMessage from "@/constants/messages";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { bucketExpression, bucketOf, ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { toCsv, type Cell } from "@/lib/platform/collector/spend-export";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { safeForDisplay } from "@/lib/platform/retention/sensitive";
import { isValidTimeZone } from "@/lib/timezone";

// SHIELD: interaction records — every prompt a person submitted to an AI site
// (the browser extension), whatever the guard decided. The record a
// compliance reviewer searches and exports for eDiscovery: who, when, which
// site and model, the account type, the prompt's length, attached file types,
// the kinds of sensitive data found and the decision.
//
// Prompt and response text exist only where the organisation stores content,
// and are never part of the list: a reviewer with permission to read request
// contents opens them one record at a time (an audited reveal), or asks for
// them in an export (also audited).

const TABLE = COLLECTOR_TABLES.aiInteractions;

export const INTERACTION_DECISIONS = ["allowed", "warned", "warned-sent", "redacted", "blocked"] as const;
export type InteractionDecision = (typeof INTERACTION_DECISIONS)[number];
export const ACCOUNT_TYPES = ["company", "personal", "unknown"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export type InteractionFilters = {
	userName?: string;
	/** The app, as the extension names it (`gemini-web`). */
	client?: string;
	decision?: InteractionDecision;
	/** A kind of sensitive data found (`email`). */
	kind?: string;
	accountType?: AccountType;
	/** Only records that hold prompt or response text. */
	withContent?: boolean;
	/** Matches person, app, site or model (never content). */
	q?: string;
	/** SHIELD: drill-down (C11) — only interactions where sensitive data was found. */
	sensitive?: boolean;
	/** SHIELD: drill-down (C11) — only interactions that were not sent. */
	notSent?: boolean;
};

const EVENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const KIND = /^[a-z0-9_]{1,64}$/;
const CLIENT = /^[a-z0-9._-]{1,64}$/;

export const isInteractionId = (value: unknown): value is string => typeof value === "string" && EVENT_ID.test(value);

/** Filters from a request body, keeping only well-formed values. */
export function parseInteractionFilters(body: unknown): InteractionFilters {
	const raw = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
	const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 256) : undefined);
	return {
		userName: text(raw.userName),
		client: typeof raw.client === "string" && CLIENT.test(raw.client) ? raw.client : undefined,
		decision: INTERACTION_DECISIONS.find((d) => d === raw.decision),
		kind: typeof raw.kind === "string" && KIND.test(raw.kind) ? raw.kind : undefined,
		accountType: ACCOUNT_TYPES.find((a) => a === raw.accountType),
		withContent: raw.withContent === true ? true : undefined,
		q: text(raw.q)?.slice(0, 128),
		sensitive: raw.sensitive === true ? true : undefined,
		notSent: raw.notSent === true ? true : undefined,
	};
}

export function interactionWhere(tenantId: string, window: Window, f: InteractionFilters): string {
	const parts = [tenantPredicate(tenantId), `occurred_at >= ${ch(window.start)}`, `occurred_at <= ${ch(window.end)}`];
	if (f.userName) parts.push(`user_name = '${esc(f.userName)}'`);
	if (f.client) parts.push(`client = '${esc(f.client)}'`);
	if (f.decision) parts.push(`decision = '${esc(f.decision)}'`);
	if (f.kind) parts.push(`has(splitByChar(',', kinds), '${esc(f.kind)}')`);
	if (f.accountType) parts.push(`account_type = '${esc(f.accountType)}'`);
	if (f.withContent) parts.push(`(prompt != '' OR response != '')`);
	if (f.sensitive) parts.push(`kinds != ''`);
	if (f.notSent) parts.push(`sent = 0`);
	if (f.q) {
		const q = esc(f.q);
		parts.push(`(positionCaseInsensitive(user_name, '${q}') > 0 OR positionCaseInsensitive(client, '${q}') > 0 OR positionCaseInsensitive(site, '${q}') > 0 OR positionCaseInsensitive(model, '${q}') > 0)`);
	}
	return parts.join(" AND ");
}

export type InteractionRow = {
	eventId: string;
	occurredAt: string;
	userName: string;
	hostName: string;
	environment: string;
	source: string;
	client: string;
	site: string;
	accountType: string;
	model: string;
	promptLength: number;
	attachmentCount: number;
	attachmentTypes: string[];
	kinds: string[];
	decision: string;
	sent: boolean;
	policyVersion: string;
	/** Whether prompt or response text is stored for this record (never the text). */
	hasPrompt: boolean;
	hasResponse: boolean;
	responseLength: number;
	contentTruncated: boolean;
};

export type InteractionsReport = {
	summary: { interactions: number; people: number; apps: number; withSensitive: number; blocked: number; notSent: number; personal: number; withContent: number };
	trend: { bucket: string; interactions: number; withSensitive: number }[];
	byApp: { client: string; interactions: number; withSensitive: number }[];
	byPerson: { userName: string; interactions: number; withSensitive: number; lastAt: string }[];
	byKind: { kind: string; interactions: number }[];
	rows: InteractionRow[];
	/** More records matched than `rows` holds; the export has them all. */
	truncated: boolean;
};

const LIST_LIMIT = 200;
export const EXPORT_LIMIT = 100_000;
/** With text, each record is masked again on the way out: fewer per export. */
export const CONTENT_EXPORT_LIMIT = 10_000;

const ROW_COLUMNS = `event_id, toString(occurred_at) AS occurred, user_name, host_name, environment, source, client, site, account_type, model,
	prompt_length, attachment_count, attachment_types, kinds, decision, sent, policy_version,
	prompt != '' AS has_prompt, response != '' AS has_response, response_length, content_truncated`;

type RawRow = {
	event_id: string;
	occurred: string;
	user_name: string;
	host_name: string;
	environment: string;
	source: string;
	client: string;
	site: string;
	account_type: string;
	model: string;
	prompt_length: number | string;
	attachment_count: number | string;
	attachment_types: string;
	kinds: string;
	decision: string;
	sent: number | string;
	policy_version: string;
	has_prompt: number | string;
	has_response: number | string;
	response_length: number | string;
	content_truncated: number | string;
	prompt?: string;
	response?: string;
};

const list = (raw: string) => (raw || "").split(",").map((s) => s.trim()).filter(Boolean);
const flag = (value: unknown) => value === 1 || value === "1" || value === true;

export function toInteractionRow(r: RawRow): InteractionRow {
	return {
		eventId: r.event_id,
		occurredAt: r.occurred,
		userName: r.user_name,
		hostName: r.host_name,
		environment: r.environment,
		source: r.source,
		client: r.client,
		site: r.site,
		accountType: r.account_type || "unknown",
		model: r.model,
		promptLength: num(r.prompt_length),
		attachmentCount: num(r.attachment_count),
		attachmentTypes: list(r.attachment_types),
		kinds: list(r.kinds),
		decision: r.decision,
		sent: flag(r.sent),
		policyVersion: r.policy_version || "",
		hasPrompt: flag(r.has_prompt),
		hasResponse: flag(r.has_response),
		responseLength: num(r.response_length),
		contentTruncated: flag(r.content_truncated),
	};
}

export async function getInteractionsReport(tenantId: string, window: Window, filters: InteractionFilters, zone = "UTC"): Promise<InteractionsReport> {
	const where = interactionWhere(tenantId, window, filters);
	const zoneOk = isValidTimeZone(zone) ? zone : "UTC";
	const { interval, label } = bucketOf(window);
	const bucket = bucketExpression("occurred_at", interval, label, zoneOk);
	const from = `FROM ${TABLE} FINAL WHERE ${where}`;

	const [summary, trend, byApp, byPerson, byKind, rows] = await Promise.all([
		readCollector<Record<string, number>>(
			`SELECT count() AS interactions, uniqExactIf(user_name, user_name != '') AS people, uniqExact(client) AS apps,
				countIf(kinds != '') AS with_sensitive, countIf(decision = 'blocked') AS blocked, countIf(sent = 0) AS not_sent,
				countIf(account_type = 'personal') AS personal, countIf(prompt != '' OR response != '') AS with_content ${from}`,
			tenantId
		),
		readCollector<{ bucket: string; interactions: number; with_sensitive: number }>(
			`SELECT ${bucket} AS bucket, count() AS interactions, countIf(kinds != '') AS with_sensitive ${from} GROUP BY bucket ORDER BY bucket`,
			tenantId
		),
		readCollector<{ client: string; interactions: number; with_sensitive: number }>(
			`SELECT client, count() AS interactions, countIf(kinds != '') AS with_sensitive ${from} GROUP BY client ORDER BY interactions DESC LIMIT 20`,
			tenantId
		),
		readCollector<{ user_name: string; interactions: number; with_sensitive: number; last_at: string }>(
			`SELECT user_name, count() AS interactions, countIf(kinds != '') AS with_sensitive, toString(max(occurred_at)) AS last_at
			${from} AND user_name != '' GROUP BY user_name ORDER BY interactions DESC LIMIT 20`,
			tenantId
		),
		readCollector<{ kind: string; interactions: number }>(
			`SELECT arrayJoin(splitByChar(',', kinds)) AS kind, count() AS interactions ${from} AND kinds != '' GROUP BY kind ORDER BY interactions DESC LIMIT 20`,
			tenantId
		),
		readCollector<RawRow>(`SELECT ${ROW_COLUMNS} ${from} ORDER BY occurred_at DESC LIMIT ${LIST_LIMIT + 1}`, tenantId),
	]);

	const s = summary[0] || {};
	return {
		summary: {
			interactions: num(s.interactions),
			people: num(s.people),
			apps: num(s.apps),
			withSensitive: num(s.with_sensitive),
			blocked: num(s.blocked),
			notSent: num(s.not_sent),
			personal: num(s.personal),
			withContent: num(s.with_content),
		},
		trend: trend.map((t) => ({ bucket: t.bucket, interactions: num(t.interactions), withSensitive: num(t.with_sensitive) })),
		byApp: byApp.map((a) => ({ client: a.client, interactions: num(a.interactions), withSensitive: num(a.with_sensitive) })),
		byPerson: byPerson.map((p) => ({ userName: p.user_name, interactions: num(p.interactions), withSensitive: num(p.with_sensitive), lastAt: p.last_at })),
		byKind: byKind.map((k) => ({ kind: k.kind, interactions: num(k.interactions) })),
		rows: rows.slice(0, LIST_LIMIT).map(toInteractionRow),
		truncated: rows.length > LIST_LIMIT,
	};
}

export type InteractionContent = { eventId: string; prompt: string; response: string; truncated: boolean };

/**
 * One record's stored prompt and response, for an audited reveal. Null when
 * there is no such record; empty strings when nothing is stored for it. The
 * text was masked at ingest; it is masked again for display, so a value an
 * older rule missed is not shown either.
 */
export async function getInteractionContent(tenantId: string, eventId: string): Promise<InteractionContent | null> {
	if (!isInteractionId(eventId)) return null;
	const [row] = await readCollector<{ prompt: string; response: string; content_truncated: number | string }>(
		`SELECT prompt, response, content_truncated FROM ${TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND event_id = '${esc(eventId)}' LIMIT 1`,
		tenantId
	);
	if (!row) return null;
	return { eventId, prompt: safeForDisplay(row.prompt || ""), response: safeForDisplay(row.response || ""), truncated: flag(row.content_truncated) };
}

export type ExportFormat = "csv" | "json";
export const parseExportFormat = (value: unknown): ExportFormat => (value === "json" ? "json" : "csv");

/** Every matching record, oldest first; with `includeContent`, the stored text too. */
export async function readInteractionsForExport(tenantId: string, window: Window, filters: InteractionFilters, includeContent: boolean) {
	const columns = includeContent ? `${ROW_COLUMNS}, prompt, response` : ROW_COLUMNS;
	const rows = await readCollector<RawRow>(
		`SELECT ${columns} FROM ${TABLE} FINAL WHERE ${interactionWhere(tenantId, window, filters)} ORDER BY occurred_at LIMIT ${includeContent ? CONTENT_EXPORT_LIMIT : EXPORT_LIMIT}`,
		tenantId
	);
	return rows.map((r) => ({
		...toInteractionRow(r),
		...(includeContent ? { prompt: safeForDisplay(r.prompt || ""), response: safeForDisplay(r.response || "") } : {}),
	}));
}

export type ExportRow = Awaited<ReturnType<typeof readInteractionsForExport>>[number];

export function interactionsCsv(rows: ExportRow[], includeContent: boolean): string {
	const m = getMessage();
	const header: Cell[] = [...m.AI_INTERACTIONS_CSV_HEADER, ...(includeContent ? m.AI_INTERACTIONS_CSV_CONTENT_HEADER : [])];
	return toCsv([
		header,
		...rows.map((r): Cell[] => [
			r.eventId,
			r.occurredAt,
			r.userName,
			r.hostName,
			r.environment,
			r.client,
			r.site,
			m.AI_INTERACTIONS_ACCOUNT_LABELS[r.accountType] || r.accountType,
			r.model,
			r.promptLength,
			r.attachmentCount,
			r.attachmentTypes.join("; "),
			r.kinds.join("; "),
			m.AI_INTERACTIONS_DECISION_LABELS[r.decision] || r.decision,
			r.sent ? m.AI_INTERACTIONS_YES : m.AI_INTERACTIONS_NO,
			r.policyVersion,
			r.hasPrompt || r.hasResponse ? m.AI_INTERACTIONS_YES : m.AI_INTERACTIONS_NO,
			...(includeContent ? [r.prompt ?? "", r.response ?? ""] : []),
		]),
	]);
}

/** JSON Lines: one record per line, as eDiscovery tools ingest them. */
export function interactionsJsonl(rows: ExportRow[]): string {
	return rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
}
