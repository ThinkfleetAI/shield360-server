import getMessage from "@/constants/messages";
import type { GovernancePolicyFramework } from "@/types/governance-report";
import { FRAMEWORK_IDS, buildControlsExport, buildControlsReport, isFrameworkId } from "./evaluate";
import { readControlEvidence } from "./sources";
import { DEFAULT_PERIOD, PERIODS, type AppScope, type ControlsExport, type ControlsReport, type PeriodId } from "./types";
// SHIELD: control status history.
import { readControlHistory } from "./history";
import {
	CONTROL_HISTORY_MAX_RANGE_DAYS,
	CONTROL_HISTORY_RETENTION_DAYS,
	CONTROL_HISTORY_BREACH_WINDOW_DAYS,
	CONTROL_HISTORY_PRESENCE_WINDOW_DAYS,
	historyRangeForPeriod,
	validateHistoryRange,
	type ControlHistoryReport,
} from "./history-model";

// SHIELD: control status by framework — what the routes call.

export type ControlsQuery = { framework: GovernancePolicyFramework | null; period: PeriodId };

export const CONTROLS_EXPORT_FORMATS = ["json", "csv"] as const;
export type ControlsExportFormat = (typeof CONTROLS_EXPORT_FORMATS)[number];

// SHIELD: the CSV export (csv.ts).
export { controlsCsv } from "./csv";

/**
 * Reads `?framework=&period=`. A value it does not know is refused rather
 * than ignored. The environment is never a parameter: it is the caller's own,
 * from the session, and anything else in the query is ignored.
 */
export function parseControlsQuery(params: URLSearchParams): [string | null, ControlsQuery | null] {
	const m = getMessage();
	const framework = params.get("framework")?.trim() || "";
	if (framework && !isFrameworkId(framework)) return [m.CONTROLS_INVALID_PARAM("framework"), null];
	const period = params.get("period")?.trim() || DEFAULT_PERIOD;
	if (!(PERIODS as readonly string[]).includes(period)) return [m.CONTROLS_INVALID_PARAM("period"), null];
	return [null, { framework: (framework as GovernancePolicyFramework) || null, period: period as PeriodId }];
}

// ---------------------------------------------------------------- SHIELD: control status history

export type HistoryRange = { from: string; to: string };
export type ControlsHistoryQuery = HistoryRange & { framework: GovernancePolicyFramework };

const rangeError = (name: "from" | "to" | "range") => {
	const m = getMessage();
	return name === "range" ? m.CONTROLS_HISTORY_INVALID_RANGE(CONTROL_HISTORY_MAX_RANGE_DAYS) : m.CONTROLS_INVALID_PARAM(name);
};

/**
 * Reads `?from=&to=` (yyyy-mm-dd, UTC). Both or neither: neither gives the
 * period's days ending with the last full day. The range is bounded
 * (history-model.ts).
 */
export function parseHistoryRange(params: URLSearchParams, period: PeriodId, now = new Date()): [string | null, HistoryRange | null] {
	const from = params.get("from")?.trim() || "";
	const to = params.get("to")?.trim() || "";
	if (!from && !to) return [null, historyRangeForPeriod(period, now)];
	const [err, range] = validateHistoryRange(from, to, now);
	return err || !range ? [rangeError(err ?? "range"), null] : [null, range];
}

/** Reads `?framework=&from=&to=` for the history route: all three are required. */
export function parseHistoryQuery(params: URLSearchParams, now = new Date()): [string | null, ControlsHistoryQuery | null] {
	const m = getMessage();
	const framework = params.get("framework")?.trim() || "";
	if (!isFrameworkId(framework)) return [m.CONTROLS_INVALID_PARAM("framework"), null];
	const [err, range] = validateHistoryRange(params.get("from")?.trim() || "", params.get("to")?.trim() || "", now);
	if (err || !range) return [rangeError(err ?? "range"), null];
	return [null, { framework, ...range }];
}

export async function getControlsHistory(tenantId: string, query: ControlsHistoryQuery): Promise<ControlHistoryReport> {
	const [report] = await readControlHistory(tenantId, [query.framework], query.from, query.to);
	return report;
}

// ----------------------------------------------------------------

/** SHIELD: compliance per app — the evidence for one app when there is one, else the environment's, read as before. */
const evidenceFor = (tenantId: string, period: PeriodId, now: Date, app?: AppScope | null) =>
	app ? readControlEvidence(tenantId, period, now, undefined, app) : readControlEvidence(tenantId, period, now);

/** SHIELD: compliance per app — `app` reads the evidence for one app where a source supports it (scope.ts). */
export async function getControlsReport(tenantId: string, query: ControlsQuery, now = new Date(), app?: AppScope | null): Promise<ControlsReport> {
	const { evidence, unavailable } = await evidenceFor(tenantId, query.period, now, app);
	return buildControlsReport(evidence, query.period, query.framework ?? FRAMEWORK_IDS[0], unavailable);
}

/**
 * SHIELD: compliance per app — with `app`, the status is the app's
 * (scope.ts). The daily history is recorded for the environment only, so it
 * stays the environment's; an app's evidence package labels it so.
 */
export async function getControlsExport(
	tenantId: string,
	query: ControlsQuery,
	now = new Date(),
	range: HistoryRange = historyRangeForPeriod(query.period, now),
	app?: AppScope | null
): Promise<ControlsExport> {
	const { evidence, unavailable } = await evidenceFor(tenantId, query.period, now, app);
	const report = buildControlsExport(evidence, query.period, query.framework, unavailable, tenantId);
	// SHIELD: control status history — the same frameworks, over the range.
	const frameworks = await readControlHistory(tenantId, report.frameworks.map((f) => f.id), range.from, range.to);
	return {
		...report,
		history: {
			from: range.from,
			to: range.to,
			firstRecordedDay: frameworks[0]?.firstRecordedDay ?? null,
			presenceWindowDays: CONTROL_HISTORY_PRESENCE_WINDOW_DAYS,
			breachWindowDays: CONTROL_HISTORY_BREACH_WINDOW_DAYS,
			retentionDays: CONTROL_HISTORY_RETENTION_DAYS,
			frameworks,
		},
	};
}
