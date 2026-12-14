import getMessage from "@/constants/messages";
import { DEFAULT_OPTIONS, type DashboardDefinition, type Panel, type PanelOptions, type PanelQuery, type VizType } from "@/lib/query-dashboards/definition";
import type { WorkspaceId } from "@/lib/workspaces/catalog";

// SHIELD: query dashboards — one starter dashboard per workspace, built from
// the query engine's own sources (lib/query/sources.ts). Created only when
// someone asks for it ("Create starter dashboard"), never inserted for every
// organization. Each starter reads only its workspace's sources, so whoever
// holds the workspace can read every panel. Pure.

type Spec = { id: string; title: string; viz: VizType; query: PanelQuery; options?: Partial<PanelOptions>; grid: Panel["grid"] };

const panel = (s: Spec): Panel => ({ id: s.id, title: s.title, description: "", type: "query", viz: s.viz, query: s.query, options: { ...DEFAULT_OPTIONS, ...s.options }, timeOverride: null, grid: s.grid });

const promql = (name: string, expr: string, hidden = false) => ({ name, type: "promql" as const, expr, ...(hidden ? { hidden: true } : {}) });

function engineering(): Panel[] {
	const t = getMessage().QD_STARTER_PANELS.engineering;
	return [
		panel({
			id: "eng-requests",
			title: t.requests,
			viz: "timeseries",
			query: { queries: [promql("A", 'sum by (service) (rate(spans_total{kind="server"}[5m]))')], formulas: [] },
			options: { unit: "reqps", legend: "{{service}}" },
			grid: { x: 0, y: 0, w: 6, h: 9 },
		}),
		panel({
			id: "eng-errors",
			title: t.errors,
			viz: "timeseries",
			query: {
				queries: [promql("A", 'sum(rate(spans_total{kind="server",status="error"}[5m]))', true), promql("B", 'sum(rate(spans_total{kind="server"}[5m]))', true)],
				formulas: [{ name: "F1", expr: "A / B * 100", fill: "zero" }],
			},
			options: { unit: "percent", legend: getMessage().QD_STARTER_LEGEND_ERROR_RATE },
			grid: { x: 6, y: 0, w: 6, h: 9 },
		}),
		panel({
			id: "eng-p95",
			title: t.p95,
			viz: "timeseries",
			query: { queries: [promql("A", 'histogram_quantile(0.95, sum by (le, service) (rate(span_duration_seconds_bucket{kind="server"}[5m])))')], formulas: [] },
			options: { unit: "seconds", legend: "{{service}}" },
			grid: { x: 0, y: 9, w: 8, h: 9 },
		}),
		panel({
			id: "eng-error-stat",
			title: t.errorStat,
			viz: "stat",
			query: {
				queries: [promql("A", 'sum(rate(spans_total{kind="server",status="error"}[5m]))', true), promql("B", 'sum(rate(spans_total{kind="server"}[5m]))', true)],
				formulas: [{ name: "F1", expr: "A / B * 100", fill: "zero" }],
			},
			options: { unit: "percent", reduce: "last", thresholds: [{ value: 1, color: "warning" }, { value: 5, color: "error" }] },
			grid: { x: 8, y: 9, w: 4, h: 9 },
		}),
	];
}

function security(): Panel[] {
	const t = getMessage().QD_STARTER_PANELS.security;
	return [
		panel({
			id: "sec-waf",
			title: t.waf,
			viz: "timeseries",
			query: { queries: [promql("A", 'sum by (decision) (increase(edge_events_total{category="waf"}[5m]))')], formulas: [] },
			options: { legend: "{{decision}}", stacked: true },
			grid: { x: 0, y: 0, w: 6, h: 9 },
		}),
		panel({
			id: "sec-bots",
			title: t.bots,
			viz: "timeseries",
			query: { queries: [promql("A", 'sum by (decision) (increase(edge_events_total{category="bots"}[5m]))')], formulas: [] },
			options: { legend: "{{decision}}", stacked: true },
			grid: { x: 6, y: 0, w: 6, h: 9 },
		}),
		panel({
			id: "sec-rasp",
			title: t.rasp,
			viz: "bar",
			query: { queries: [promql("A", "sum by (attack) (increase(rasp_events_total[1h]))")], formulas: [] },
			options: { legend: "{{attack}}", reduce: "sum" },
			grid: { x: 0, y: 9, w: 6, h: 9 },
		}),
		panel({
			id: "sec-ai-events",
			title: t.aiEvents,
			viz: "stat",
			query: { queries: [promql("A", "sum(increase(ai_security_events_total[1h]))")], formulas: [] },
			options: { reduce: "sum" },
			grid: { x: 6, y: 9, w: 3, h: 9 },
		}),
		panel({
			id: "sec-detections",
			title: t.detections,
			viz: "pie",
			query: { queries: [promql("A", "sum by (severity) (increase(detections_total[1h]))")], formulas: [] },
			options: { legend: "{{severity}}", reduce: "sum" },
			grid: { x: 9, y: 9, w: 3, h: 9 },
		}),
	];
}

function finance(): Panel[] {
	const t = getMessage().QD_STARTER_PANELS.finance;
	return [
		// Estimated and billed are separate sources and separate panels: a sum of both would count a vendor twice.
		panel({
			id: "fin-estimated",
			title: t.estimated,
			viz: "timeseries",
			query: { queries: [promql("A", "sum by (provider) (increase(ai_usage_cost_usd_total[1h]))")], formulas: [] },
			options: { unit: "usd", legend: "{{provider}}", stacked: true },
			grid: { x: 0, y: 0, w: 8, h: 9 },
		}),
		panel({
			id: "fin-estimated-total",
			title: t.estimatedTotal,
			viz: "stat",
			query: { queries: [promql("A", "sum(increase(ai_usage_cost_usd_total[1h]))")], formulas: [] },
			options: { unit: "usd", reduce: "sum" },
			grid: { x: 8, y: 0, w: 4, h: 9 },
		}),
		panel({
			id: "fin-billed",
			title: t.billed,
			viz: "bar",
			query: { queries: [promql("A", 'sum by (source, currency) (increase(vendor_billed_cost_total{basis="billed"}[1h]))')], formulas: [] },
			options: { legend: "{{source}} ({{currency}})", reduce: "sum" },
			grid: { x: 0, y: 9, w: 6, h: 9 },
		}),
		panel({
			id: "fin-tokens",
			title: t.tokens,
			viz: "pie",
			query: { queries: [promql("A", "sum by (model) (increase(ai_tokens_total[1h]))")], formulas: [] },
			options: { legend: "{{model}}", reduce: "sum" },
			grid: { x: 6, y: 9, w: 6, h: 9 },
		}),
	];
}

function compliance(): Panel[] {
	const t = getMessage().QD_STARTER_PANELS.compliance;
	return [
		panel({
			id: "cmp-interactions",
			title: t.interactions,
			viz: "timeseries",
			query: { queries: [promql("A", "sum by (decision) (increase(ai_interactions_total[1h]))")], formulas: [] },
			options: { legend: "{{decision}}", stacked: true },
			grid: { x: 0, y: 0, w: 8, h: 9 },
		}),
		panel({
			id: "cmp-interactions-total",
			title: t.interactionsTotal,
			viz: "stat",
			query: { queries: [promql("A", "sum(increase(ai_interactions_total[1h]))")], formulas: [] },
			options: { reduce: "sum" },
			grid: { x: 8, y: 0, w: 4, h: 9 },
		}),
		panel({
			id: "cmp-guard",
			title: t.guard,
			viz: "bar",
			query: { queries: [promql("A", "sum by (action) (increase(guard_decisions_total[1h]))")], formulas: [] },
			options: { legend: "{{action}}", reduce: "sum" },
			grid: { x: 0, y: 9, w: 6, h: 9 },
		}),
		panel({
			id: "cmp-accounts",
			title: t.accounts,
			viz: "pie",
			query: { queries: [promql("A", "sum by (account_type) (increase(ai_interactions_total[1h]))")], formulas: [] },
			options: { legend: "{{account_type}}", reduce: "sum" },
			grid: { x: 6, y: 9, w: 6, h: 9 },
		}),
	];
}

const PANELS: Record<WorkspaceId, () => Panel[]> = { engineering, security, finance };

/** The starter dashboard of a workspace: its title, description and definition. */
export function starterDashboard(workspace: WorkspaceId): { title: string; description: string; definition: DashboardDefinition } {
	const m = getMessage();
	return {
		title: m.QD_STARTER_TITLE[workspace],
		description: m.QD_STARTER_DESCRIPTION[workspace],
		definition: { version: 1, time: workspace === "engineering" || workspace === "security" ? "6h" : "7d", panels: PANELS[workspace](), variables: [] },
	};
}
