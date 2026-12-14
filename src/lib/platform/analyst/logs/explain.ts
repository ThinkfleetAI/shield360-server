import type { MetricParams } from "@/lib/platform/common";
import type { LogLevelBucket, LogPattern } from "@/lib/platform/connectors/datasource/types";
import { runAnalystTask, type RefusalReason } from "../service";
import { revealText } from "../privacy";

// SHIELD: AI analyst — "Explain these logs". The log explorer's current
// selection (its filters, search and range) summed up by the analyst model:
// what is happening, the likely causes, and what to check next.
//
// What the model reads is aggregate and masked: the counts by level and the
// most frequent patterns (templates whose values are placeholders), with their
// counts, levels, apps and first and last times. Never a raw line: a pattern's
// example row stays behind. Names it meets are pseudonymised for the call and
// put back for the reader, who may already read these logs. One bounded call,
// under the analyst's switch, budget and hourly cap like its other runs.

export const EXPLAIN_MAX_PATTERNS = 20;
export const EXPLAIN_MAX_OUTPUT_TOKENS = 700;

export const EXPLAIN_LOGS_SYSTEM_PROMPT = [
	"You are Shield360's AI analyst. Someone is looking at a selection of their application logs and asked what they mean.",
	"Below, as JSON: the selection's filters and window, the number of lines at each level, and the most frequent patterns, where values (numbers, ids, emails, tokens) are placeholders such as <num> or <id>.",
	"Write short markdown in three sections with these headings: **What's happening** (two to four sentences), **Likely causes** (a bulleted list, most likely first, each tied to the patterns that show it) and **Check next** (a bulleted list of concrete steps: a trace, a dependency, a recent change, a setting).",
	"Quote patterns exactly as given, placeholders included. Use only numbers that appear in the data; do not invent counts, rates or times. Say so when the data is too thin to explain. Warnings printed by a runtime or library (deprecations, SSL modes) are noise unless they line up with the errors: say which they are.",
	"Names written as aliases such as person-1 must be used exactly as written. No title, greeting or sign-off.",
].join(" ");

export type ExplainInput = {
	params: MetricParams;
	patterns: LogPattern[];
	levels: LogLevelBucket[];
};

/** The brief: the selection, level totals and the top patterns, never an example line. */
export function explainBrief({ params, patterns, levels }: ExplainInput): Record<string, unknown> {
	const totals: Record<string, number> = {};
	for (const b of levels) totals[b.level || "unknown"] = (totals[b.level || "unknown"] || 0) + (Number(b.count) || 0);
	const cfg = (params.selectedConfig || {}) as Record<string, unknown>;
	const pick = (k: string) => (Array.isArray(cfg[k]) && (cfg[k] as unknown[]).length ? cfg[k] : undefined);
	return {
		window: { from: params.timeLimit?.start ?? null, to: params.timeLimit?.end ?? null, range: params.timeLimit?.type ?? null },
		filters: {
			apps: pick("serviceNames") ?? pick("services"),
			severities: pick("severities"),
			sources: pick("logSources"),
			environments: pick("environments"),
			search: typeof cfg.search === "string" && cfg.search ? cfg.search : undefined,
			traces: pick("traceIds") ? (cfg.traceIds as unknown[]).length : undefined,
		},
		linesByLevel: totals,
		patterns: [...patterns]
			.sort((a, b) => b.count - a.count)
			.slice(0, EXPLAIN_MAX_PATTERNS)
			.map((p) => ({ pattern: p.pattern, count: p.count, levels: p.levels, apps: p.services, firstSeen: p.firstSeen, lastSeen: p.lastSeen })),
	};
}

export type ExplainResult =
	| { status: "ok"; text: string; model: string; patterns: number }
	| { status: "refused"; reason: RefusalReason }
	| { status: "empty" }
	| { status: "failed"; errorCode: string };

export async function explainLogs(
	scope: { organisationId: string; databaseConfigId: string },
	input: ExplainInput,
	now: Date = new Date()
): Promise<ExplainResult> {
	if (!input.patterns.length && !input.levels.some((b) => Number(b.count) > 0)) return { status: "empty" };
	const brief = explainBrief(input);
	const result = await runAnalystTask({
		organisationId: scope.organisationId,
		databaseConfigId: scope.databaseConfigId,
		feature: "analyst.logs",
		subject: { type: "logs", id: scope.databaseConfigId },
		now: () => now,
		maxSteps: 1,
		maxOutputTokens: EXPLAIN_MAX_OUTPUT_TOKENS,
		prepare: async ({ pseudonymiser }) => ({
			system: EXPLAIN_LOGS_SYSTEM_PROMPT,
			brief: pseudonymiser.text(JSON.stringify(brief)),
			wrapUp: "Write the explanation now, from the data given.",
			inputSummary: { patterns: (brief.patterns as unknown[]).length, levels: Object.keys(brief.linesByLevel as object).length },
		}),
	});
	if (result.status === "refused") return { status: "refused", reason: result.reason };
	if (result.status === "failed") return { status: "failed", errorCode: result.errorCode };
	return { status: "ok", text: revealText(result.text, result.subjects), model: result.model, patterns: (brief.patterns as unknown[]).length };
}
