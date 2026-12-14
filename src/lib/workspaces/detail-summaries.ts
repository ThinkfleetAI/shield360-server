import type { CaseView } from "@/lib/platform/cases/types";
import type { FindingView } from "@/lib/platform/governance/findings/types";

// SHIELD: workspace detail drawers (workspace isolation, owner 2026-11-17).
// A workspace never links into another workspace's pages; where a record it
// shows belongs to another workspace, a side panel shows the part of that
// record this workspace is entitled to. These are the server-side cuts: each
// keeps only the fields the panel shows, and never free text that may name a
// person (descriptions, resolutions, owners, root causes) or who a case is
// about. Pure and client-safe.

/** A rule-engine rule id: a UUID, or the short ids older rules carry. */
export const isRuleId = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

/** An OpenTelemetry trace id (32 hex), or the 16-hex form older exporters wrote. */
export const isTraceId = (value: unknown): value is string => typeof value === "string" && /^(?:[0-9a-f]{16}|[0-9a-f]{32})$/i.test(value);

/** An OpenTelemetry span id (16 hex). */
export const isSpanId = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{16}$/i.test(value);

/** What another workspace sees of a security case: its state, never who it is about or its notes. */
export type CaseSummary = Pick<CaseView, "id" | "title" | "severity" | "status" | "source" | "slaDueAt" | "breached" | "evidenceCount" | "createdAt" | "closedAt">;

export function caseSummaryOf(view: CaseView): CaseSummary {
	return {
		id: view.id,
		title: view.title,
		severity: view.severity,
		status: view.status,
		source: view.source,
		slaDueAt: view.slaDueAt,
		breached: view.breached,
		evidenceCount: view.evidenceCount,
		createdAt: view.createdAt,
		closedAt: view.closedAt,
	};
}

/** What another workspace sees of a compliance finding: its state and controls, never its owner or the text recorded on it. */
export type FindingSummary = Pick<
	FindingView,
	"id" | "title" | "severity" | "status" | "source" | "framework" | "controlIds" | "dueDate" | "actionDoneAt" | "createdAt" | "closedAt"
>;

export function findingSummaryOf(view: FindingView): FindingSummary {
	return {
		id: view.id,
		title: view.title,
		severity: view.severity,
		status: view.status,
		source: view.source,
		framework: view.framework,
		controlIds: [...view.controlIds],
		dueDate: view.dueDate,
		actionDoneAt: view.actionDoneAt,
		createdAt: view.createdAt,
		closedAt: view.closedAt,
	};
}

/** One model's share of a trace's spend. */
export type TraceCostModel = { model: string; calls: number; cost: number; inputTokens: number; outputTokens: number };

/** What Finance sees of one trace: where it ran and what its model calls cost — never prompts, responses or attributes. */
export type TraceCost = {
	traceId: string;
	service: string;
	entry: string;
	/** The span the cost finding pointed at, when it is in the trace. */
	example: { service: string; operation: string; durationMs: number; model: string; cost: number } | null;
	startedAt: string | null;
	durationMs: number;
	calls: number;
	cost: number;
	inputTokens: number;
	outputTokens: number;
	models: TraceCostModel[];
};

const num = (value: unknown): number => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};
const str = (value: unknown): string => (typeof value === "string" ? value : value == null ? "" : String(value));

/** The trace's cost from its by-model rows and its root / example spans (rows as ClickHouse returns them). */
export function traceCostOf(traceId: string, modelRows: Record<string, unknown>[], spanRows: Record<string, unknown>[]): TraceCost | null {
	if (!modelRows.length && !spanRows.length) return null;
	const models = modelRows
		.map((row) => ({ model: str(row.model), calls: num(row.calls), cost: num(row.cost), inputTokens: num(row.input_tokens), outputTokens: num(row.output_tokens) }))
		.filter((row) => row.model)
		.sort((a, b) => b.cost - a.cost);
	const root = spanRows.find((row) => num(row.is_root) === 1) ?? null;
	const example = spanRows.find((row) => num(row.is_example) === 1) ?? null;
	const startedAt = modelRows.map((row) => str(row.started_at)).filter(Boolean).sort()[0] || str(root?.started_at) || null;
	return {
		traceId,
		service: str(root?.service) || str(example?.service),
		entry: str(root?.entry),
		example: example
			? { service: str(example.service), operation: str(example.operation), durationMs: num(example.duration_ns) / 1e6, model: str(example.model), cost: num(example.cost) }
			: null,
		startedAt,
		durationMs: root ? num(root.duration_ns) / 1e6 : 0,
		calls: models.reduce((sum, row) => sum + row.calls, 0),
		cost: models.reduce((sum, row) => sum + row.cost, 0),
		inputTokens: models.reduce((sum, row) => sum + row.inputTokens, 0),
		outputTokens: models.reduce((sum, row) => sum + row.outputTokens, 0),
		models,
	};
}
