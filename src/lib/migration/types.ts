import type { PanelOptions, VizType, GridPos } from "@/lib/query-dashboards/definition";
import type { QdVariable } from "@/lib/query-dashboards/variables";

// SHIELD: migration — what the Datadog and Grafana migration tool shows and
// imports. Pure and client-safe: the preview page and the server share it.
//
// Every panel, monitor and SLO read from an export ends up as one item with a
// status:
//
//   ok           mapped by the deterministic rules, with the same meaning
//   review       mapped, but a person should check it: an approximation the
//                rules note, or a query the AI translated (always review)
//   unsupported  not imported; `reason` says why. Nothing is dropped
//                without being listed.

export type MigrationSource = "datadog" | "grafana";
export type ItemStatus = "ok" | "review" | "unsupported";

/** The upload limit, checked again on the server. */
export const MIGRATION_MAX_BYTES = 5 * 1024 * 1024;
/** Dashboards, monitors and SLOs read from one upload. */
export const MIGRATION_LIMITS = Object.freeze({ dashboards: 50, widgets: 400, monitors: 500, slos: 200, aiQueries: 20, aiQueryLength: 2_000, depth: 64 });

export type MigratedQuery = {
	/** The engine's query name (q1, query1, …). */
	name: string;
	/** The query as it was in the export. */
	original: string;
	/** PromQL for the query engine, or null when it could not be translated. */
	expr: string | null;
	hidden?: boolean;
	/** Set when the AI translated it: the item is then "review". */
	ai?: boolean;
	/** Why it was not translated; it may still be offered to the AI. */
	reason?: string;
	/** Whether the AI may try it (a translation was refused, not the widget). */
	aiCandidate?: boolean;
};

export type MigratedFormula = { name: string; original: string; expr: string | null; reason?: string };

export type PanelItem = {
	/** Unique across the plan: "<dashboard key>/<panel id>". */
	id: string;
	title: string;
	/** The widget or panel type in the export (timeseries, query_value, stat…). */
	originalType: string;
	status: ItemStatus;
	viz: VizType | null;
	queries: MigratedQuery[];
	formulas: MigratedFormula[];
	options: Partial<PanelOptions>;
	grid: GridPos;
	notes: string[];
	reason?: string;
};

export type DashboardPlan = {
	key: string;
	source: MigrationSource;
	title: string;
	description: string;
	panels: PanelItem[];
	variables: QdVariable[];
	notes: string[];
};

/** The alert rule a monitor becomes (the body createRule accepts). */
export type RuleDraft = {
	name: string;
	type: "query_threshold";
	severity: "warning" | "critical";
	params: Record<string, unknown>;
	cooldownMinutes?: number;
};

export type MonitorItem = {
	id: string;
	name: string;
	originalType: string;
	original: string;
	status: ItemStatus;
	/** The query part, translated: what an AI translation replaces. */
	query: MigratedQuery | null;
	rules: RuleDraft[];
	notes: string[];
	reason?: string;
};

/** The SLO a Datadog SLO becomes (the body createSlo accepts). */
export type SloDraft = {
	name: string;
	description: string;
	service: string;
	indicator: "availability" | "latency";
	latencyThresholdMs: number | null;
	target: number;
	windowDays: 7 | 28 | 30;
};

export type SloItem = { id: string; name: string; originalType: string; original: string; status: ItemStatus; slo: SloDraft | null; notes: string[]; reason?: string };

/** What the export shows their Datadog agent collected, for the collector config. */
export type Detected = {
	hostMetrics: boolean;
	containers: boolean;
	kubernetes: boolean;
	logs: boolean;
	apm: boolean;
	/** Custom metric names (DogStatsD), at most 50. */
	customMetrics: string[];
	/** Integrations seen by metric prefix (postgresql, redis, nginx…). */
	integrations: string[];
};

export type MigrationPlan = {
	source: MigrationSource;
	dashboards: DashboardPlan[];
	monitors: MonitorItem[];
	slos: SloItem[];
	/** Anything in the export that is not a dashboard, monitor or SLO we read. */
	skipped: { what: string; reason: string }[];
	detected: Detected;
	counts: Record<ItemStatus, number>;
};

export const emptyDetected = (): Detected => ({ hostMetrics: false, containers: false, kubernetes: false, logs: false, apm: false, customMetrics: [], integrations: [] });

/** One query for the AI to translate. */
export type AiRequestItem = { id: string; dialect: "datadog" | "grafana"; text: string };
export type AiResultItem = { id: string; expr: string | null; error?: string };

export type ImportSelection = { dashboards: string[]; monitors: string[]; slos: string[] };

export type ImportResult = {
	dashboards: { key: string; id: string; title: string; panels: number; skipped: { id: string; reason: string }[] }[];
	rules: { id: string; name: string; monitor: string }[];
	slos: { id: string; name: string }[];
	failed: { what: string; name: string; reason: string }[];
};

export function countStatuses(plan: Pick<MigrationPlan, "dashboards" | "monitors" | "slos">): Record<ItemStatus, number> {
	const counts: Record<ItemStatus, number> = { ok: 0, review: 0, unsupported: 0 };
	for (const d of plan.dashboards) for (const p of d.panels) counts[p.status]++;
	for (const m of plan.monitors) counts[m.status]++;
	for (const s of plan.slos) counts[s.status]++;
	return counts;
}
