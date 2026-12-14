import { gatewayFetch, GatewayHttpError, NetworkPolicy } from "@/lib/platform/agent-gateway/http";

// GitHub Copilot as GitHub reports it, read with the GitHub Copilot
// connector's token:
//
//   - Usage metrics (GET …/copilot/metrics/reports/users-1-day and
//     organization-1-day): daily NDJSON reports behind signed download links.
//     Per user: interactions, code generations and acceptances, lines
//     suggested and added, which surfaces were used (agent, chat, CLI, cloud
//     agent, code review), CLI tokens, and the same counts by editor,
//     feature, language and model. Aggregates only: GitHub does not report a
//     prompt, a completion or code here.
//   - Copilot audit-log events (GET …/audit-log?phrase=action:copilot): seat
//     assignments, policy and content-exclusion changes. GitHub Enterprise
//     Cloud only, and the token needs read:audit_log.
//
// Seat activity (last_activity_at / last_activity_editor) comes with the seat
// list the spend side already reads (sources/seat-vendors.ts).

export const METRICS_API_VERSION = "2026-03-10";
const REST_API_VERSION = "2022-11-28";
const MAX_REPORT_BYTES = 64 * 1024 * 1024;
const MAX_AUDIT_PAGES = 50;

export type CopilotScope = { kind: "organization" | "enterprise"; owner: string };

export type CopilotClient = {
	base: string;
	token: string;
	scope: CopilotScope;
	network: NetworkPolicy;
};

export class CopilotReadError extends Error {}

const SLUG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
export const isGitHubSlug = (value: string) => SLUG.test(value);

/** The owner whose metrics and audit log are read: the enterprise when one is set, else the organisation. */
export function copilotScope(org: string, enterprise: string): CopilotScope {
	const e = enterprise.trim();
	if (e) {
		if (!isGitHubSlug(e)) throw new CopilotReadError("That is not a GitHub enterprise slug.");
		return { kind: "enterprise", owner: e };
	}
	if (!isGitHubSlug(org)) throw new CopilotReadError("That is not a GitHub organization name.");
	return { kind: "organization", owner: org };
}

const ownerPath = (s: CopilotScope) => (s.kind === "enterprise" ? `enterprises/${s.owner}` : `orgs/${s.owner}`);

function headers(c: CopilotClient, version: string) {
	return { Authorization: `Bearer ${c.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": version };
}

/** A GitHub error, with the status, never the token or the response's headers. */
function failure(what: string, status: number, body: string) {
	const hint =
		status === 403 || status === 404
			? " (check the token's access, and that the Copilot usage metrics policy is enabled)"
			: "";
	return new CopilotReadError(`Reading Copilot ${what} failed: HTTP ${status}${hint}. ${body.slice(0, 160)}`.trim());
}

// ---------------------------------------------------------------- reports

/** Parses NDJSON (or a JSON array or a single object) into records. */
export function parseReport(text: string): Record<string, unknown>[] {
	const trimmed = text.trim();
	if (!trimmed) return [];
	if (trimmed.startsWith("[")) {
		try {
			const arr = JSON.parse(trimmed);
			return Array.isArray(arr) ? arr.filter(isObject) : [];
		} catch {
			// Fall through to line by line.
		}
	}
	const out: Record<string, unknown>[] = [];
	for (const line of trimmed.split(/\r?\n/)) {
		if (!line.trim()) continue;
		try {
			const v = JSON.parse(line);
			if (isObject(v)) out.push(v);
		} catch {
			// A malformed line is skipped, not fatal.
		}
	}
	return out;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Reads one daily report: the API answers with signed download links, which
 * are fetched without the token (they are pre-authorised, and the token must
 * not reach the storage host). Empty when GitHub has no report for the day.
 */
export async function readDailyReport(c: CopilotClient, report: "users-1-day" | "organization-1-day" | "enterprise-1-day", day: string) {
	const url = `${c.base}/${ownerPath(c.scope)}/copilot/metrics/reports/${report}?day=${encodeURIComponent(day)}`;
	const res = await gatewayFetch(url, { headers: headers(c, METRICS_API_VERSION) }, c.network);
	if (res.status === 204 || res.status === 404) return [];
	const text = res.body.toString("utf8");
	if (res.status < 200 || res.status >= 300) throw failure("usage metrics", res.status, text);
	let links: string[] = [];
	try {
		const parsed = JSON.parse(text) as { download_links?: unknown };
		links = Array.isArray(parsed.download_links) ? parsed.download_links.filter((l): l is string => typeof l === "string") : [];
	} catch {
		throw new CopilotReadError("Reading Copilot usage metrics failed: the response was not JSON.");
	}
	const records: Record<string, unknown>[] = [];
	for (const link of links.slice(0, 20)) {
		if (!/^https:\/\//i.test(link)) continue;
		const file = await gatewayFetch(link, { method: "GET" }, c.network, { maxBytes: MAX_REPORT_BYTES, timeoutMs: 60_000 });
		if (file.status < 200 || file.status >= 300) throw new CopilotReadError(`Downloading a Copilot usage report failed: HTTP ${file.status}.`);
		if (file.truncated) throw new CopilotReadError("A Copilot usage report was larger than Shield360 reads.");
		records.push(...parseReport(file.body.toString("utf8")));
	}
	return records;
}

// ---------------------------------------------------------------- mapping

const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) && n > 0 ? n : 0;
};
const int = (v: unknown) => Math.round(num(v));
const text = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : typeof v === "number" ? String(v) : "");
const flag = (v: unknown) => (v === true ? 1 : 0);
const obj = (v: unknown): Record<string, unknown> => (isObject(v) ? v : {});
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);

export type CopilotCounts = {
	user_initiated_interaction_count: number;
	code_generation_activity_count: number;
	code_acceptance_activity_count: number;
	loc_suggested_to_add_sum: number;
	loc_suggested_to_delete_sum: number;
	loc_added_sum: number;
	loc_deleted_sum: number;
};

export function countsOf(r: Record<string, unknown>): CopilotCounts {
	return {
		user_initiated_interaction_count: int(r.user_initiated_interaction_count),
		code_generation_activity_count: int(r.code_generation_activity_count),
		code_acceptance_activity_count: int(r.code_acceptance_activity_count),
		loc_suggested_to_add_sum: int(r.loc_suggested_to_add_sum),
		loc_suggested_to_delete_sum: int(r.loc_suggested_to_delete_sum),
		loc_added_sum: int(r.loc_added_sum),
		loc_deleted_sum: int(r.loc_deleted_sum),
	};
}

export type CopilotUserDay = CopilotCounts & {
	day: string;
	user_login: string;
	user_id: string;
	ai_credits_used: number;
	used_agent: number;
	used_chat: number;
	used_cli: number;
	used_cloud_agent: number;
	used_code_review: number;
	cli_session_count: number;
	cli_request_count: number;
	cli_prompt_tokens: number;
	cli_output_tokens: number;
	vscode_agent_session_count: number;
	adoption_phase: string;
};

export type CopilotBreakdown = CopilotCounts & {
	day: string;
	user_login: string;
	dimension: "ide" | "feature" | "language_feature" | "language_model" | "model_feature";
	ide: string;
	feature: string;
	language: string;
	model: string;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** One users-1-day record as a row, or null when it names no user or day. */
export function userDayOf(r: Record<string, unknown>, fallbackDay: string): CopilotUserDay | null {
	const login = text(r.user_login, 100);
	const day = DAY.test(text(r.day)) ? text(r.day) : fallbackDay;
	if (!login || !DAY.test(day)) return null;
	const cli = obj(r.totals_by_cli);
	const cliTokens = obj(cli.token_usage);
	const phase = obj(r.ai_adoption_phase);
	return {
		day,
		user_login: login,
		user_id: text(r.user_id, 40),
		...countsOf(r),
		ai_credits_used: num(r.ai_credits_used),
		used_agent: flag(r.used_agent) || flag(r.used_vscode_agent),
		used_chat: flag(r.used_chat),
		used_cli: flag(r.used_cli),
		used_cloud_agent: flag(r.used_copilot_cloud_agent) || flag(r.used_copilot_coding_agent),
		used_code_review: flag(r.used_copilot_code_review_active),
		cli_session_count: int(cli.session_count),
		cli_request_count: int(cli.request_count),
		cli_prompt_tokens: int(cliTokens.prompt_tokens_sum),
		cli_output_tokens: int(cliTokens.output_tokens_sum),
		vscode_agent_session_count: int(obj(r.totals_by_vscode_agent).session_count),
		adoption_phase: text(phase.phase ?? phase.name ?? phase.label, 60),
	};
}

/** The record's per-editor, feature, language and model splits. */
export function breakdownsOf(r: Record<string, unknown>, day: string, login: string): CopilotBreakdown[] {
	const out: CopilotBreakdown[] = [];
	const add = (dimension: CopilotBreakdown["dimension"], entries: unknown) => {
		for (const e of list(entries).slice(0, 200)) {
			out.push({
				day,
				user_login: login,
				dimension,
				ide: text(e.ide, 80),
				feature: text(e.feature, 80),
				language: text(e.language, 80),
				model: text(e.model, 120),
				...countsOf(e),
			});
		}
	};
	add("ide", r.totals_by_ide);
	add("feature", r.totals_by_feature);
	add("language_feature", r.totals_by_language_feature);
	add("language_model", r.totals_by_language_model);
	add("model_feature", r.totals_by_model_feature);
	return out;
}

export type CopilotOrgDay = CopilotCounts & {
	day: string;
	daily_active_users: number;
	weekly_active_users: number;
	monthly_active_users: number;
	monthly_active_chat_users: number;
	monthly_active_agent_users: number;
	daily_active_cli_users: number;
	daily_active_cloud_agent_users: number;
	daily_active_vscode_agent_users: number;
};

export function orgDayOf(r: Record<string, unknown>, fallbackDay: string): CopilotOrgDay | null {
	const day = DAY.test(text(r.day)) ? text(r.day) : fallbackDay;
	if (!DAY.test(day)) return null;
	return {
		day,
		...countsOf(r),
		daily_active_users: int(r.daily_active_users),
		weekly_active_users: int(r.weekly_active_users),
		monthly_active_users: int(r.monthly_active_users),
		monthly_active_chat_users: int(r.monthly_active_chat_users),
		monthly_active_agent_users: int(r.monthly_active_agent_users),
		daily_active_cli_users: int(r.daily_active_cli_users),
		daily_active_cloud_agent_users: int(r.daily_active_copilot_cloud_agent_users),
		daily_active_vscode_agent_users: int(r.daily_active_vscode_agent_users),
	};
}

// ---------------------------------------------------------------- seats

/** A seat's activity as GitHub lists it (GET /orgs/{org}/copilot/billing/seats). */
export type CopilotSeatActivity = {
	user_login: string;
	plan: string;
	assigning_team: string;
	created_at: string | null;
	last_activity_at: string | null;
	last_activity_editor: string;
	last_authenticated_at: string | null;
	pending_cancellation_date: string | null;
};

export function seatActivityOf(s: Record<string, unknown>): CopilotSeatActivity | null {
	const login = text(obj(s.assignee).login, 100);
	if (!login) return null;
	const when = (v: unknown) => (typeof v === "string" && v ? v : null);
	const cancel = when(s.pending_cancellation_date);
	return {
		user_login: login,
		plan: text(s.plan_type, 40),
		assigning_team: text(obj(s.assigning_team).slug ?? obj(s.assigning_team).name, 200),
		created_at: when(s.created_at),
		last_activity_at: when(s.last_activity_at),
		// e.g. "vscode/1.105.0/copilot-chat/0.32.0": editor and plugin versions.
		last_activity_editor: text(s.last_activity_editor, 200),
		last_authenticated_at: when(s.last_authenticated_at),
		pending_cancellation_date: cancel && DAY.test(cancel.slice(0, 10)) ? cancel.slice(0, 10) : null,
	};
}

// ---------------------------------------------------------------- audit log

export type CopilotAuditEvent = {
	event_id: string;
	at: string;
	action: string;
	actor: string;
	target_user: string;
	target_team: string;
	operation_type: string;
};

/**
 * One audit-log entry, kept to who did what to whom and when. Everything else
 * GitHub attaches (IP addresses, user agents, tokens' hashed ids, request
 * bodies) is dropped.
 */
export function auditEventOf(r: Record<string, unknown>): CopilotAuditEvent | null {
	const action = text(r.action, 120);
	if (!action.startsWith("copilot.")) return null;
	const ms = Number(r["@timestamp"] ?? r.created_at);
	const at = Number.isFinite(ms) && ms > 0 ? new Date(ms) : new Date(text(r.created_at));
	if (Number.isNaN(at.getTime())) return null;
	const id = text(r._document_id, 120) || `${action}:${at.getTime()}:${text(r.actor, 100)}:${text(r.user, 100)}`;
	return {
		event_id: id,
		at: at.toISOString(),
		action,
		actor: text(r.actor, 100),
		target_user: text(r.user, 100),
		target_team: text(r.team, 200),
		operation_type: text(r.operation_type, 40),
	};
}

/** Copilot audit-log events since a day, oldest first, following GitHub's cursor. */
export async function readAuditEvents(c: CopilotClient, sinceDay: string): Promise<CopilotAuditEvent[]> {
	if (!DAY.test(sinceDay)) throw new CopilotReadError("Bad audit-log start day.");
	const phrase = encodeURIComponent(`action:copilot created:>=${sinceDay}`);
	let url: string | null = `${c.base}/${ownerPath(c.scope)}/audit-log?phrase=${phrase}&per_page=100&order=asc`;
	const out: CopilotAuditEvent[] = [];
	for (let page = 0; url && page < MAX_AUDIT_PAGES; page++) {
		const res = await gatewayFetch(url, { headers: headers(c, REST_API_VERSION) }, c.network);
		const body = res.body.toString("utf8");
		if (res.status < 200 || res.status >= 300) throw failure("audit log (needs GitHub Enterprise Cloud and read:audit_log)", res.status, body);
		let entries: unknown;
		try {
			entries = JSON.parse(body);
		} catch {
			throw new GatewayHttpError("The audit log response was not JSON.");
		}
		for (const e of list(entries)) {
			const ev = auditEventOf(e);
			if (ev) out.push(ev);
		}
		url = nextLink(res.headers.get("link"), c.base);
	}
	return out;
}

/** The rel="next" URL of a Link header, only when it stays on the API host. */
export function nextLink(link: string | null, base: string): string | null {
	if (!link) return null;
	for (const part of link.split(",")) {
		const m = part.match(/<([^>]+)>\s*;\s*rel="next"/);
		if (!m) continue;
		try {
			const next = new URL(m[1]);
			return next.origin === new URL(base).origin ? next.href : null;
		} catch {
			return null;
		}
	}
	return null;
}
