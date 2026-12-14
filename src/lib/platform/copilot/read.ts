import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { COHORT_K_FLOOR } from "@/lib/platform/coding-agents/table-details";
import { consoleLog } from "@/utils/log";
import {
	COPILOT_AUDIT_EVENTS_TABLE,
	COPILOT_ORG_DAILY_TABLE,
	COPILOT_SEAT_ACTIVITY_TABLE,
	COPILOT_USAGE_BREAKDOWN_TABLE,
	COPILOT_USER_DAILY_TABLE,
} from "./table-details";

// GitHub Copilot as GitHub reports it, for the Copilot page. Every figure here
// is measured by GitHub (daily reports, seat list, audit log); ratios derived
// from them are labelled derived by the page. Nothing here is estimated.

export const COPILOT_WINDOWS = [7, 28, 90] as const;
export type CopilotWindow = (typeof COPILOT_WINDOWS)[number];
export const isCopilotWindow = (v: unknown): v is CopilotWindow => COPILOT_WINDOWS.includes(Number(v) as CopilotWindow);

export type CopilotUserRow = {
	login: string;
	/** True when the login is hidden from this viewer (cohort floor). */
	masked: boolean;
	activeDays: number;
	interactions: number;
	generations: number;
	acceptances: number;
	locSuggested: number;
	locAdded: number;
	usedAgent: boolean;
	usedChat: boolean;
	usedCli: boolean;
	usedCloudAgent: boolean;
	cliTokens: number;
	lastActivityAt: string | null;
	lastActivityEditor: string;
};

export type CopilotBreakdownRow = { key: string; users: number; interactions: number; generations: number; acceptances: number; locAdded: number };

export type CopilotOverview = {
	connected: boolean;
	window: CopilotWindow;
	firstDay: string | null;
	lastDay: string | null;
	totals: {
		peakDailyActive: number;
		users: number;
		interactions: number;
		generations: number;
		acceptances: number;
		locSuggested: number;
		locAdded: number;
		cliTokens: number;
		agentUsers: number;
		cloudAgentUsers: number;
	};
	daily: { day: string; activeUsers: number; interactions: number; acceptances: number }[];
	seats: { total: number; active30: number; neverUsed: number; pendingCancellation: number };
	users: CopilotUserRow[];
	byEditor: CopilotBreakdownRow[];
	byFeature: CopilotBreakdownRow[];
	byLanguage: CopilotBreakdownRow[];
	byModel: CopilotBreakdownRow[];
	audit: { at: string; action: string; actor: string; target: string }[];
};

async function read<T>(query: string, tenantId: string): Promise<T[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A Copilot query was about to run without its tenant filter.");
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) {
		if (!/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) consoleLog(`Copilot query failed: ${String(err).slice(0, 300)}`);
		return [];
	}
	return (Array.isArray(data) ? data : []) as T[];
}

const n = (v: unknown) => Number(v) || 0;
const s = (v: unknown) => (v === null || v === undefined || v === "\\N" ? "" : String(v));
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Editor family from GitHub's "vscode/1.105.0/copilot-chat/0.32.0". */
export const editorOf = (raw: string) => raw.split("/")[0] || "";

/**
 * The Copilot overview for a tenant over the last `window` days. Logins of
 * people active on fewer than COHORT_K_FLOOR days are hidden from viewers who
 * are not admins, as everywhere else per-person coding data is shown.
 */
export async function copilotOverview(tenantId: string, window: CopilotWindow, opts: { isAdmin: boolean; now?: Date }): Promise<CopilotOverview> {
	const t = tenantPredicate(tenantId);
	const now = opts.now || new Date();
	const from = dayOf(new Date(now.getTime() - window * 86_400_000));
	const range = `${t} AND day >= '${from}'`;
	const breakdown = (dimension: string, keyExpr: string) =>
		read<Record<string, unknown>>(
			`SELECT ${keyExpr} AS key, uniqExact(user_login) AS users, sum(user_initiated_interaction_count) AS interactions,
				sum(code_generation_activity_count) AS generations, sum(code_acceptance_activity_count) AS acceptances, sum(loc_added_sum) AS loc_added
			FROM ${COPILOT_USAGE_BREAKDOWN_TABLE} FINAL WHERE ${range} AND dimension = '${dimension}' AND ${keyExpr} != ''
			GROUP BY key ORDER BY generations + interactions DESC LIMIT 25`,
			tenantId
		);
	const [totals, daily, users, seats, seatRows, byEditor, byFeature, byLanguage, byModel, audit, connectors] = await Promise.all([
		read<Record<string, unknown>>(
			`SELECT min(day) AS first_day, max(day) AS last_day, uniqExact(user_login) AS users,
				sum(user_initiated_interaction_count) AS interactions, sum(code_generation_activity_count) AS generations,
				sum(code_acceptance_activity_count) AS acceptances, sum(loc_suggested_to_add_sum) AS loc_suggested, sum(loc_added_sum) AS loc_added,
				sum(cli_prompt_tokens + cli_output_tokens) AS cli_tokens,
				uniqExactIf(user_login, used_agent = 1) AS agent_users, uniqExactIf(user_login, used_cloud_agent = 1) AS cloud_agent_users
			FROM ${COPILOT_USER_DAILY_TABLE} FINAL WHERE ${range}`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT toString(day) AS day, uniqExact(user_login) AS active_users, sum(user_initiated_interaction_count) AS interactions,
				sum(code_acceptance_activity_count) AS acceptances
			FROM ${COPILOT_USER_DAILY_TABLE} FINAL WHERE ${range} GROUP BY day ORDER BY day`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT user_login AS login, uniqExact(day) AS active_days, sum(user_initiated_interaction_count) AS interactions,
				sum(code_generation_activity_count) AS generations, sum(code_acceptance_activity_count) AS acceptances,
				sum(loc_suggested_to_add_sum) AS loc_suggested, sum(loc_added_sum) AS loc_added,
				max(used_agent) AS used_agent, max(used_chat) AS used_chat, max(used_cli) AS used_cli, max(used_cloud_agent) AS used_cloud_agent,
				sum(cli_prompt_tokens + cli_output_tokens) AS cli_tokens
			FROM ${COPILOT_USER_DAILY_TABLE} FINAL WHERE ${range} GROUP BY login ORDER BY interactions + generations DESC LIMIT 500`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT count() AS total, countIf(last_activity_at >= now() - INTERVAL 30 DAY) AS active30,
				countIf(last_activity_at IS NULL) AS never_used, countIf(pending_cancellation_date IS NOT NULL) AS pending
			FROM ${COPILOT_SEAT_ACTIVITY_TABLE} FINAL WHERE ${t}`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT user_login AS login, toString(last_activity_at) AS last_activity_at, last_activity_editor
			FROM ${COPILOT_SEAT_ACTIVITY_TABLE} FINAL WHERE ${t}`,
			tenantId
		),
		breakdown("ide", "ide"),
		breakdown("feature", "feature"),
		breakdown("language_feature", "language"),
		breakdown("model_feature", "model"),
		read<Record<string, unknown>>(
			`SELECT toString(at) AS at, action, actor, if(target_user != '', target_user, target_team) AS target
			FROM ${COPILOT_AUDIT_EVENTS_TABLE} FINAL WHERE ${t} AND at >= toDateTime('${from} 00:00:00') ORDER BY at DESC LIMIT 100`,
			tenantId
		),
		read<Record<string, unknown>>(
			`SELECT (SELECT count() FROM ${COPILOT_SEAT_ACTIVITY_TABLE} WHERE ${t}) + (SELECT count() FROM ${COPILOT_USER_DAILY_TABLE} WHERE ${t}) AS rows`,
			tenantId
		),
	]);

	const seatByLogin = new Map(seatRows.map((r) => [s(r.login), r]));
	const userRows: CopilotUserRow[] = users.map((r, i) => {
		const seat = seatByLogin.get(s(r.login));
		const masked = !opts.isAdmin && n(r.active_days) < COHORT_K_FLOOR;
		return {
			login: masked ? `#${i + 1}` : s(r.login),
			masked,
			activeDays: n(r.active_days),
			interactions: n(r.interactions),
			generations: n(r.generations),
			acceptances: n(r.acceptances),
			locSuggested: n(r.loc_suggested),
			locAdded: n(r.loc_added),
			usedAgent: n(r.used_agent) > 0,
			usedChat: n(r.used_chat) > 0,
			usedCli: n(r.used_cli) > 0,
			usedCloudAgent: n(r.used_cloud_agent) > 0,
			cliTokens: n(r.cli_tokens),
			lastActivityAt: masked ? null : s(seat?.last_activity_at) || null,
			lastActivityEditor: masked ? "" : editorOf(s(seat?.last_activity_editor)),
		};
	});
	const rows = (list: Record<string, unknown>[]): CopilotBreakdownRow[] =>
		list.map((r) => ({
			key: s(r.key),
			users: n(r.users),
			interactions: n(r.interactions),
			generations: n(r.generations),
			acceptances: n(r.acceptances),
			locAdded: n(r.loc_added),
		}));
	const tot = totals[0] || {};
	const seat = seats[0] || {};
	const dailyRows = daily.map((r) => ({ day: s(r.day), activeUsers: n(r.active_users), interactions: n(r.interactions), acceptances: n(r.acceptances) }));
	// Audit actors and targets are people too: hidden from viewers who are not admins.
	const auditRows = audit.map((r) => ({
		at: s(r.at),
		action: s(r.action),
		actor: opts.isAdmin ? s(r.actor) : "",
		target: opts.isAdmin ? s(r.target) : "",
	}));
	return {
		connected: n(connectors[0]?.rows) > 0,
		window,
		firstDay: n(tot.users) ? s(tot.first_day) || null : null,
		lastDay: n(tot.users) ? s(tot.last_day) || null : null,
		totals: {
			peakDailyActive: dailyRows.reduce((max, d) => Math.max(max, d.activeUsers), 0),
			users: n(tot.users),
			interactions: n(tot.interactions),
			generations: n(tot.generations),
			acceptances: n(tot.acceptances),
			locSuggested: n(tot.loc_suggested),
			locAdded: n(tot.loc_added),
			cliTokens: n(tot.cli_tokens),
			agentUsers: n(tot.agent_users),
			cloudAgentUsers: n(tot.cloud_agent_users),
		},
		daily: dailyRows,
		seats: { total: n(seat.total), active30: n(seat.active30), neverUsed: n(seat.never_used), pendingCancellation: n(seat.pending) },
		users: userRows,
		byEditor: rows(byEditor),
		byFeature: rows(byFeature),
		byLanguage: rows(byLanguage),
		byModel: rows(byModel),
		audit: auditRows,
	};
}
