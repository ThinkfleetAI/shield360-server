import { runAnalystTask } from "@/lib/platform/analyst/service";
import { revealText } from "@/lib/platform/analyst/privacy";
import type { SummaryResult } from "@/lib/problems/rex";
import type { ProblemDetailView } from "@/lib/problems/shared";
import type { ChangedRow, LikelyCause, RootInvestigation, Stat } from "@/lib/problems/investigation-shared";

// SHIELD: problem investigation — Rex explains the "what changed" evidence,
// on request. Advisory only: the likely causes are already ranked by a fixed
// rule (investigation-shared.ts rankCauses) and Rex is told to explain that
// order, not to choose another. What the model reads is numbers and names:
// windows, request/error/latency figures, operation, dependency and error
// type names, masked log patterns (placeholders for numbers, ids and secrets,
// masked in ClickHouse), change labels and minutes. Never a log line, an
// error message, an alert body or a trace's attributes. Names are
// pseudonymised for the call and put back for the reader. One bounded call,
// under the analyst's switch, on-demand setting, budget and hourly cap.

export const EXPLAIN_MAX_OUTPUT_TOKENS = 700;

export const EXPLAIN_SYSTEM_PROMPT = [
	"You are Rex, Shield360's AI analyst. An engineer is investigating why a service started to degrade.",
	"Below, as JSON: the baseline window (the hour before the start) against the degraded window, the service's request, error and latency numbers in each, the endpoints, dependencies, error types and masked log patterns that changed, nearby releases and setting or flag changes, and the likely causes Shield360 ranked by a fixed rule with their strength.",
	"The ranking is decided. Explain it in that order; do not re-rank. If the evidence for the first cause looks thin, say what would confirm or rule it out.",
	"Write short markdown in three sections with these headings: **What changed** (two to four sentences), **Most likely why** (a short bulleted list, one bullet per cause given, each tied to its evidence) and **Check next** (a bulleted list of concrete steps: a trace to open, a dependency to check, a change to roll back).",
	"Use only names and numbers that appear in the data; do not invent counts, rates or times. Names written as aliases such as service-1 must be used exactly as written. No title, greeting or sign-off.",
].join(" ");

const round = (v: number | null | undefined, digits = 3) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** digits) / 10 ** digits);
const stat = (s: Stat | null) => s && { calls: s.calls, errorRate: round(s.errorRate), p95Ms: round(s.p95, 1) };
const row = (r: ChangedRow) => ({ name: r.name, kind: r.kind, target: r.target, before: stat(r.before), after: stat(r.after), isNew: r.isNew });

function cause(c: LikelyCause): Record<string, unknown> {
	const base = { kind: c.kind, strength: c.strength };
	switch (c.kind) {
		case "change":
			return { ...base, change: { kind: c.change.kind, label: c.change.label, minutesBeforeStart: c.change.minutesBefore, sameService: c.change.sameEntity } };
		case "dependency":
		case "endpoint":
			return { ...base, row: row(c.row) };
		case "new_error":
			return { ...base, errorType: c.error.type, operation: c.error.operation, count: c.error.after, share: round(c.share) };
		case "traffic":
			return { ...base, requestsPerMinuteBefore: round(c.before, 1), requestsPerMinuteAfter: round(c.after, 1), factor: round(c.factor, 2) };
		case "infra":
			return { ...base, host: c.entity, metric: c.metric, value: round(c.value) };
		case "restart":
			return { ...base, newInstances: c.newInstances, goneInstances: c.goneInstances };
		case "log_pattern":
			return { ...base, level: c.pattern.level, pattern: c.pattern.template.slice(0, 160), before: c.pattern.before, after: c.pattern.after };
	}
}

/** The brief: numbers and names only, never free text from a log, error or alert. */
export function investigationBrief(problem: ProblemDetailView, inv: RootInvestigation): Record<string, unknown> {
	return { problem: { severity: problem.severity, status: problem.status, signals: problem.signalCount }, ...comparisonFacts(inv) };
}

/** SHIELD: Investigate an issue — the comparison's numbers and names, as the brief carries them (compare_app reads the same). */
export function comparisonFacts(inv: RootInvestigation): Record<string, unknown> {
	const iso = (ms: number) => new Date(ms).toISOString();
	return {
		root: { name: inv.label, isService: !!inv.service },
		windows: { baseline: { from: iso(inv.windows.baseline.from), to: iso(inv.windows.baseline.to) }, degraded: { from: iso(inv.windows.degraded.from), to: iso(inv.windows.degraded.to) } },
		red: inv.red && {
			before: { requestsPerMinute: round(inv.red.before.perMinute, 1), errorRate: round(inv.red.before.errorRate), p50Ms: round(inv.red.before.p50, 1), p95Ms: round(inv.red.before.p95, 1), p99Ms: round(inv.red.before.p99, 1) },
			after: { requestsPerMinute: round(inv.red.after.perMinute, 1), errorRate: round(inv.red.after.errorRate), p50Ms: round(inv.red.after.p50, 1), p95Ms: round(inv.red.after.p95, 1), p99Ms: round(inv.red.after.p99, 1) },
		},
		endpoints: inv.endpoints.slice(0, 5).map(row),
		dependencies: inv.dependencies.slice(0, 5).map(row),
		errorTypes: inv.errors.slice(0, 5).map((e) => ({ operation: e.operation, type: e.type, before: e.before, after: e.after, isNew: e.isNew })),
		logPatterns: inv.patterns.slice(0, 5).map((p) => ({ level: p.level, pattern: p.template.slice(0, 160), before: p.before, after: p.after, isNew: p.isNew })),
		infrastructure: { hosts: inv.infra.hosts.slice(0, 5).map((h) => ({ host: h.entity, cpu: round(h.cpu), memory: round(h.memory) })), newInstances: inv.infra.newInstances, goneInstances: inv.infra.goneInstances },
		changes: inv.changes.slice(0, 8).map((c) => ({ kind: c.kind, label: c.label, minutesBeforeStart: c.minutesBefore, sameService: c.sameEntity })),
		rankedCauses: inv.causes.map(cause),
		notRead: inv.partial,
	};
}

export async function explainInvestigation(scope: { organisationId: string; databaseConfigId: string }, problem: ProblemDetailView, inv: RootInvestigation, now = new Date()): Promise<SummaryResult> {
	const brief = investigationBrief(problem, inv);
	const result = await runAnalystTask({
		organisationId: scope.organisationId,
		databaseConfigId: scope.databaseConfigId,
		feature: "analyst.investigation",
		subject: { type: "problem", id: problem.id },
		now: () => now,
		maxSteps: 1,
		maxOutputTokens: EXPLAIN_MAX_OUTPUT_TOKENS,
		prepare: async ({ pseudonymiser }) => ({
			system: EXPLAIN_SYSTEM_PROMPT,
			brief: pseudonymiser.text(JSON.stringify(brief)),
			wrapUp: "Write the explanation now, from the data given.",
			inputSummary: { causes: inv.causes.length, endpoints: inv.endpoints.length, dependencies: inv.dependencies.length, changes: inv.changes.length },
		}),
	});
	if (result.status === "refused") return { status: "refused", reason: result.reason };
	if (result.status === "failed") return { status: "failed", errorCode: result.errorCode };
	return { status: "ok", text: revealText(result.text, result.subjects), model: result.model };
}
