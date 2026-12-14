import { loadSubscriptions } from "@/lib/platform/collector/cost";
import { ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { NOT_IN_DIRECTORY } from "@/lib/platform/collector/spend-report";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { financeLedger } from "@/lib/platform/finance/ledger";
import { directoryByUser } from "@/lib/platform/identity/read";
import { readAiCodeSettings } from "@/lib/platform/ai-code/settings";
import { PROVENANCE_TABLE } from "@/lib/platform/provenance/record";
import { provenanceRecordingFor } from "@/lib/platform/provenance/setting";
import { getRoiAssumptions } from "@/lib/platform/adoption/assumptions";
import {
	composeAdoption,
	type ActionRow,
	type AdoptionReport,
	type AdoptionSource,
	type AppStatsRow,
	type DailyAppRow,
	type DailyRow,
	type OverallStats,
	type UsageRow,
} from "@/lib/platform/adoption/compose";

// SHIELD: adoption & ROI — the reads behind the report. Each one is scoped to
// the tenant (readCollector refuses a query without the tenant predicate),
// and none reads content: only who reported activity, in which app, when.
// Cost comes from the shared ledger (financeLedger), the same read the
// Finance page and the CFO pack make.

const DAY_MS = 24 * 60 * 60 * 1000;
/** Most person × app rows read for one window. */
const MAX_USAGE_ROWS = 200_000;
const MAX_ACTION_ROWS = 100_000;

const missing = (err: unknown) => isMissingTable(err) || /UNKNOWN_TABLE|doesn't exist|does not exist/i.test(err instanceof Error ? err.message : String(err));
async function orEmpty<T>(read: Promise<T[]>): Promise<T[]> {
	try {
		return await read;
	} catch (err) {
		if (missing(err)) return [];
		throw err;
	}
}

/**
 * Every AI interaction a person reported, from `from` to the window's end:
 * AI tools' responses (the collector's usage), and time in AI web apps (the
 * browser extension's site activity, in seconds).
 */
export function activityEvents(tenantId: string, from: Date, end: Date): string {
	const scope = tenantPredicate(tenantId);
	return `
		SELECT 'tool' AS source, tool AS app, plan, user_name AS who, timestamp AS ts, toFloat64(1) AS weight
		FROM ${COLLECTOR_TABLES.usage} FINAL
		WHERE ${scope} AND user_name != '' AND tool != '' AND timestamp >= ${ch(from)} AND timestamp <= ${ch(end)}
		UNION ALL
		SELECT 'browser' AS source, service AS app, '' AS plan, user_name AS who, timestamp AS ts, toFloat64(seconds) AS weight
		FROM ${COLLECTOR_TABLES.siteActivity} FINAL
		WHERE ${scope} AND user_name != '' AND service != '' AND timestamp >= ${ch(from)} AND timestamp <= ${ch(end)}`;
}

const source = (v: unknown): AdoptionSource => (v === "browser" ? "browser" : "tool");

export async function readAdoptionActivity(tenantId: string, window: Window) {
	const span = Math.max(window.end.getTime() - window.start.getTime(), DAY_MS);
	const previousStart = new Date(window.start.getTime() - span);
	const weekStart = new Date(window.end.getTime() - 7 * DAY_MS);
	const monthStart = new Date(window.end.getTime() - 30 * DAY_MS);
	const earliest = new Date(Math.min(previousStart.getTime(), monthStart.getTime()));
	const inWindow = activityEvents(tenantId, window.start, window.end);
	const extended = activityEvents(tenantId, earliest, window.end);
	const stats = `uniqExactIf(who, ts >= ${ch(weekStart)}) AS wau,
			uniqExactIf(who, ts >= ${ch(monthStart)}) AS mau,
			uniqExactIf(who, ts >= ${ch(previousStart)} AND ts < ${ch(window.start)}) AS previous`;

	const [usage, appStats, overall, daily, dailyOverall] = await Promise.all([
		orEmpty(
			readCollector<Record<string, unknown>>(
				`SELECT source, app, plan, who, sum(weight) AS activity, uniqExact(toDate(ts)) AS days
				 FROM (${inWindow}) GROUP BY source, app, plan, who LIMIT ${MAX_USAGE_ROWS}`,
				tenantId
			)
		),
		orEmpty(readCollector<Record<string, unknown>>(`SELECT source, app, ${stats} FROM (${extended}) GROUP BY source, app`, tenantId)),
		orEmpty(readCollector<Record<string, unknown>>(`SELECT ${stats} FROM (${extended})`, tenantId)),
		orEmpty(
			readCollector<Record<string, unknown>>(
				`SELECT toString(toDate(ts)) AS day, source, app, uniqExact(who) AS users FROM (${inWindow}) GROUP BY day, source, app`,
				tenantId
			)
		),
		orEmpty(readCollector<Record<string, unknown>>(`SELECT toString(toDate(ts)) AS day, uniqExact(who) AS users FROM (${inWindow}) GROUP BY day`, tenantId)),
	]);
	return {
		usage: usage.map((r): UsageRow => ({ source: source(r.source), app: String(r.app ?? ""), plan: String(r.plan ?? ""), user: String(r.who ?? ""), activity: num(r.activity), days: num(r.days) })),
		appStats: appStats.map((r): AppStatsRow => ({ source: source(r.source), app: String(r.app ?? ""), wau: num(r.wau), mau: num(r.mau), previous: num(r.previous) })),
		overall: { wau: num(overall[0]?.wau), mau: num(overall[0]?.mau), previous: num(overall[0]?.previous) } as OverallStats,
		daily: daily.map((r): DailyAppRow => ({ day: String(r.day ?? ""), source: source(r.source), app: String(r.app ?? ""), users: num(r.users) })),
		dailyOverall: dailyOverall.map((r): DailyRow => ({ day: String(r.day ?? ""), users: num(r.users) })),
	};
}

/** Agents' actions in the window by person, agent and type: the work time saved is estimated from. Never their text. */
export async function readAdoptionActions(tenantId: string, window: Window): Promise<ActionRow[]> {
	const rows = await orEmpty(
		readCollector<Record<string, unknown>>(
			`SELECT if(person != '', person, initiating_human) AS person, agent, action_type AS action_type, count() AS actions
			 FROM ${PROVENANCE_TABLE}
			 WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}
			   AND action_type NOT IN ('session', 'approval', 'model_call', 'ai_request', 'other')
			 GROUP BY person, agent, action_type LIMIT ${MAX_ACTION_ROWS}`,
			tenantId
		)
	);
	return rows.map((r) => ({ person: String(r.person ?? ""), agent: String(r.agent ?? ""), actionType: String(r.action_type ?? ""), actions: num(r.actions) }));
}

/** The report for a window: the tenant's activity, its seats and ledger, and the organisation's assumptions. */
export async function adoptionReport(input: { tenantId: string; organisationId: string; projectId: string; window: Window; zone?: string }): Promise<AdoptionReport> {
	const { tenantId, window } = input;
	const [activity, actions, subscriptions, directory, ledger, assumptions, aiCode, recording] = await Promise.all([
		readAdoptionActivity(tenantId, window),
		readAdoptionActions(tenantId, window),
		loadSubscriptions(tenantId),
		directoryByUser(tenantId).catch(() => new Map<string, { department: string; displayName: string; upn?: string }>()),
		financeLedger(tenantId, window, input.zone || "UTC"),
		getRoiAssumptions(input.organisationId),
		readAiCodeSettings(tenantId, input.projectId).catch(() => ({ hourlyRate: 0 })),
		provenanceRecordingFor(tenantId).catch(() => false),
	]);
	return composeAdoption({
		window,
		...activity,
		actions,
		subscriptions,
		directory,
		notInDirectory: NOT_IN_DIRECTORY,
		ledger,
		assumptions: { minutesPerAction: assumptions.minutesPerAction, updatedAt: assumptions.updatedAt },
		hourlyRate: Number(aiCode.hourlyRate) || 0,
		recording,
	});
}
