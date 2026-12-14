// SHIELD: net value of AI code — what the agent-written lines saved, after
// the effort to fix them and what the AI cost.
//
//   hours to write   = agent-written lines × minutes per written line ÷ 60   (estimated: an assumption a person set)
//   hours saved      = hours to write − rework hours                        (rework: measured where the Collector saw it, estimated per line for the rest)
//   value            = hours saved × loaded hourly rate                     (estimated)
//   AI cost          = coding-tool spend in the same repositories and window (the spend report's repository rows: seat share plus metered usage; estimated)
//   net              = value − AI cost
//
// Lines written are measured (the provenance ledger). Nothing is shown in
// money until an hourly rate is set, and nothing at all until minutes per
// written line is: the panel asks for it instead of assuming one.
//
// Pure: the route (app/api/ai-code/value) does the reads.

import { repositoryKey } from "@/lib/platform/finance/repo-cost/repository";

export type AiCostState = "available" | "no_access" | "unavailable";

export type NetValueFigures = {
	linesWritten: number;
	hoursToWrite: number | null;
	reworkHours: number;
	hoursSaved: number | null;
	value: number | null;
	aiCost: number | null;
	net: number | null;
};

export type AiCodeNetValue = NetValueFigures & {
	/** Minutes per written line is set. */
	configured: boolean;
	minutesPerWrittenLine: number | null;
	hourlyRate: number;
	/** Share of reworked lines whose effort was measured (the rest is per line). */
	reworkMeasuredShare: number | null;
	aiCostState: AiCostState;
	/** The same coding-tool usage at list API rates, plans ignored. Context only. */
	aiCostListPrice: number | null;
	repos: (NetValueFigures & { repoKey: string })[];
};

export type NetValueInput = {
	settings: { hourlyRate: number; minutesPerWrittenLine: number | null };
	summary: {
		aiLinesWritten: number;
		reworkHours: number;
		measuredShare: number | null;
		repos: { repoKey: string; aiLinesWritten: number; reworkHours?: number }[];
	};
	/** Spend report repository rows; "no_access" without costs.read; null when unreadable. */
	spend: { repository: string; withSubscriptions: number; withoutSubscriptions: number }[] | "no_access" | null;
};

const round1 = (v: number) => Math.round(v * 10) / 10;
const cents = (v: number) => Math.round(v * 100) / 100;

function figures(lines: number, reworkHours: number, settings: NetValueInput["settings"], aiCost: number | null): NetValueFigures {
	const minutes = settings.minutesPerWrittenLine;
	const hoursToWrite = minutes === null ? null : (Math.max(0, lines) * minutes) / 60;
	const hoursSaved = hoursToWrite === null ? null : hoursToWrite - reworkHours;
	const value = hoursSaved !== null && settings.hourlyRate > 0 ? hoursSaved * settings.hourlyRate : null;
	return {
		linesWritten: lines,
		hoursToWrite: hoursToWrite === null ? null : round1(hoursToWrite),
		reworkHours: round1(reworkHours),
		hoursSaved: hoursSaved === null ? null : round1(hoursSaved),
		value: value === null ? null : cents(value),
		aiCost: aiCost === null ? null : cents(aiCost),
		net: value === null || aiCost === null ? null : cents(value - aiCost),
	};
}

export function aiCodeNetValue(input: NetValueInput): AiCodeNetValue {
	const { settings, summary } = input;
	const spendRows = Array.isArray(input.spend) ? input.spend : null;
	const costOf = new Map<string, { spend: number; list: number }>();
	for (const row of spendRows ?? []) {
		const key = repositoryKey(row.repository);
		if (!key) continue;
		const entry = costOf.get(key) ?? { spend: 0, list: 0 };
		entry.spend += row.withSubscriptions;
		entry.list += row.withoutSubscriptions;
		costOf.set(key, entry);
	}
	const repoKeys = Array.from(new Set(summary.repos.map((r) => repositoryKey(r.repoKey) || r.repoKey)));
	const aiCost = spendRows ? repoKeys.reduce((n, key) => n + (costOf.get(key)?.spend ?? 0), 0) : null;
	const aiCostListPrice = spendRows ? repoKeys.reduce((n, key) => n + (costOf.get(key)?.list ?? 0), 0) : null;

	return {
		...figures(summary.aiLinesWritten, summary.reworkHours, settings, aiCost),
		configured: settings.minutesPerWrittenLine !== null,
		minutesPerWrittenLine: settings.minutesPerWrittenLine,
		hourlyRate: settings.hourlyRate,
		reworkMeasuredShare: summary.measuredShare,
		aiCostState: input.spend === "no_access" ? "no_access" : spendRows ? "available" : "unavailable",
		aiCostListPrice: aiCostListPrice === null ? null : cents(aiCostListPrice),
		repos: summary.repos.map((r) => {
			const key = repositoryKey(r.repoKey) || r.repoKey;
			return { repoKey: r.repoKey, ...figures(r.aiLinesWritten, r.reworkHours ?? 0, settings, spendRows ? (costOf.get(key)?.spend ?? 0) : null) };
		}),
	};
}
