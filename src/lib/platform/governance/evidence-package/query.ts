import getMessage from "@/constants/messages";
import { CONTROL_HISTORY_MAX_RANGE_DAYS, historyRangeForPeriod, validateHistoryRange } from "@/lib/platform/governance/controls/history-model";
import { isFrameworkId } from "@/lib/platform/governance/controls/evaluate";
import type { PeriodId } from "@/lib/platform/governance/controls/types";
import type { GovernancePolicyFramework } from "@/types/governance-report";
// SHIELD: compliance per app.
import { isAppKey } from "@/lib/platform/governance/app-compliance/apps";

// SHIELD: evidence packages — what a request asks for.
//
// `?framework=&from=&to=`. The framework is any the Controls screen has
// (ISO/IEC 42001 when none is named). The period is a range of UTC days, both
// or neither: at most CONTROL_HISTORY_MAX_RANGE_DAYS (366) long, ending no
// later than yesterday and inside the control history's retention, the same
// rule the history export uses. Neither gives the last 90 days. The
// environment is never a parameter: it is the caller's own.
//
// SHIELD: compliance per app — `&asset=otel:<key>` asks for one app's package.
// Only the key's shape is checked here; the route looks the app up in the
// caller's own environment's inventory and refuses one it does not find.

export const DEFAULT_EVIDENCE_FRAMEWORK: GovernancePolicyFramework = "iso_42001";

export type EvidenceQuery = { framework: GovernancePolicyFramework; from: string; to: string; asset?: string };

export function parseEvidenceQuery(params: URLSearchParams, now = new Date()): [string | null, EvidenceQuery | null] {
	const m = getMessage();
	const framework = params.get("framework")?.trim() || DEFAULT_EVIDENCE_FRAMEWORK;
	if (!isFrameworkId(framework)) return [m.CONTROLS_INVALID_PARAM("framework"), null];
	const asset = params.get("asset")?.trim() || "";
	if (asset && !isAppKey(asset)) return [m.CONTROLS_INVALID_PARAM("asset"), null];
	const scoped = asset ? { asset } : {};
	const from = params.get("from")?.trim() || "";
	const to = params.get("to")?.trim() || "";
	if (!from && !to) return [null, { framework, ...historyRangeForPeriod("90d", now), ...scoped }];
	const [err, range] = validateHistoryRange(from, to, now);
	if (err || !range) {
		return [err === "range" ? m.CONTROLS_HISTORY_INVALID_RANGE(CONTROL_HISTORY_MAX_RANGE_DAYS) : m.CONTROLS_INVALID_PARAM(err ?? "from"), null];
	}
	return [null, { framework, ...range, ...scoped }];
}

export const daysInPeriod = (query: { from: string; to: string }) =>
	Math.round((Date.parse(`${query.to}T00:00:00Z`) - Date.parse(`${query.from}T00:00:00Z`)) / 86_400_000) + 1;

/** The live control status's evidence window: the shortest the Controls screen offers that covers the period, at most 90 days. */
export function statusPeriodFor(query: { from: string; to: string }): PeriodId {
	const days = daysInPeriod(query);
	return days <= 7 ? "7d" : days <= 30 ? "30d" : "90d";
}
