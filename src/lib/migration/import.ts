import getMessage from "@/constants/messages";
import { DASHBOARD_LIMITS, DEFAULT_OPTIONS, type DashboardDefinition, type Panel } from "@/lib/query-dashboards/definition";
import { isQueryDashboardError } from "@/lib/query-dashboards/errors";
import { validateDefinition, validatePanel } from "@/lib/query-dashboards/validate";
import { AI_ID, validateAiExpr } from "@/lib/migration/ai";
import { monitorWithAiQuery } from "@/lib/migration/datadog-monitor";
import { panelStatus } from "@/lib/migration/datadog-dashboard";
import { countStatuses, type DashboardPlan, type ImportResult, type ImportSelection, type MigrationPlan, type PanelItem } from "@/lib/migration/types";

// SHIELD: migration — from a plan to what is saved.
//
// The server never trusts a plan the browser sends: an import re-reads the
// uploaded document and plans it again (document.ts). The only thing the
// browser adds is the AI's translations of queries the rules could not map,
// and each of those goes through the engine's validator again (validateAiExpr)
// and is saved as "review": the panel's description says it was translated
// by AI and must be checked.
//
// Dashboards are created through the query dashboards' own store and
// validator (each panel checked alone first, so one panel the engine refuses
// is skipped and listed instead of failing the dashboard), monitors through
// createRule and SLOs through createSlo, so every check, limit and scope of
// those features applies unchanged.

type Obj = Record<string, unknown>;

/** AI translations from a body: id → PromQL, bounded. Invalid entries are dropped here and re-planned as not translated. */
export function parseAiTranslations(raw: unknown): Record<string, string> {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, string> = {};
	for (const [id, expr] of Object.entries(raw as Obj).slice(0, 2_000)) {
		if (!AI_ID.test(id)) continue;
		const checked = validateAiExpr(expr);
		if (checked.expr) out[id] = checked.expr;
	}
	return out;
}

export const aiQueryId = (panelId: string, queryName: string) => `${panelId}#${queryName}`;

/** The plan with accepted AI translations written in: those queries are marked ai and their items become "review". */
export function applyAiTranslations(plan: MigrationPlan, ai: Record<string, string>, monitors: Obj[]): MigrationPlan {
	if (!Object.keys(ai).length) return plan;
	const dashboards = plan.dashboards.map((d) => ({
		...d,
		panels: d.panels.map((p): PanelItem => {
			if (p.status !== "unsupported" || !p.viz) return p;
			let changed = false;
			const queries = p.queries.map((q) => {
				const expr = !q.expr && q.aiCandidate ? ai[aiQueryId(p.id, q.name)] : undefined;
				if (!expr) return q;
				changed = true;
				const { reason: _reason, ...rest } = q;
				return { ...rest, expr, ai: true };
			});
			if (!changed) return p;
			const { status, reason } = panelStatus(queries, p.formulas, []);
			const next: PanelItem = { ...p, queries, status: status === "ok" ? "review" : status };
			if (reason) next.reason = reason;
			else delete next.reason;
			return next;
		}),
	}));
	const monitorItems = plan.monitors.map((item, i) => {
		const expr = item.status === "unsupported" && item.query?.aiCandidate === true ? ai[item.id] : undefined;
		if (!expr || !monitors[i]) return item;
		return monitorWithAiQuery(monitors[i], i, expr) ?? item;
	});
	const next = { ...plan, dashboards, monitors: monitorItems };
	return { ...next, counts: countStatuses(next) };
}

const PANEL_ID = /^[A-Za-z0-9_-]{1,40}$/;

function panelOf(item: PanelItem, index: number): Panel {
	const m = getMessage();
	const local = item.id.split("/").pop() || `p${index}`;
	const id = PANEL_ID.test(local) ? local : `p${index}`;
	const ai = item.queries.some((q) => q.ai);
	const description = [item.status === "review" ? (ai ? m.MIG_PANEL_REVIEW_AI : m.MIG_PANEL_REVIEW) : "", ...item.notes].filter(Boolean).join(" ").slice(0, DASHBOARD_LIMITS.description);
	return {
		id,
		title: item.title.slice(0, DASHBOARD_LIMITS.title),
		description,
		type: "query",
		viz: item.viz ?? "timeseries",
		query: {
			queries: item.queries.map((q) => ({ name: q.name, type: "promql" as const, expr: q.expr ?? "", ...(q.hidden ? { hidden: true } : {}) })),
			formulas: item.formulas.map((f) => ({ name: f.name, expr: f.expr ?? "", fill: "none" as const })),
		},
		options: { ...DEFAULT_OPTIONS, ...item.options, thresholds: [...(item.options.thresholds ?? [])] },
		timeOverride: null,
		grid: item.grid,
	};
}

/** A dashboard plan as a definition the query engine accepts, and the panels it could not take, with why. */
export function dashboardDefinition(plan: DashboardPlan): { definition: DashboardDefinition; skipped: { id: string; reason: string }[] } {
	const m = getMessage();
	const skipped: { id: string; reason: string }[] = [];
	const base: DashboardDefinition = { version: 1, time: "1h", panels: [], variables: plan.variables };
	const ids = new Set<string>();
	plan.panels.forEach((item, i) => {
		if (item.status === "unsupported" || !item.viz) return void skipped.push({ id: item.id, reason: item.reason ?? m.MIG_REASON_NO_QUERIES });
		if (base.panels.length >= DASHBOARD_LIMITS.panels) return void skipped.push({ id: item.id, reason: m.MIG_REASON_TOO_MANY_PANELS(DASHBOARD_LIMITS.panels) });
		const panel = panelOf(item, i);
		while (ids.has(panel.id)) panel.id = `${panel.id.slice(0, 36)}-${i}`;
		try {
			validatePanel(panel, base);
		} catch (err) {
			if (isQueryDashboardError(err)) return void skipped.push({ id: item.id, reason: err.message });
			throw err;
		}
		ids.add(panel.id);
		base.panels.push(panel);
	});
	return { definition: validateDefinition(base), skipped };
}

export type ImportDeps = {
	createDashboard: (input: { title: string; description: string; definition: DashboardDefinition }) => Promise<{ id: string }>;
	createRule: (body: Record<string, unknown>) => Promise<{ id: string; name: string }>;
	createSlo: (body: Record<string, unknown>) => Promise<{ id: string; name: string }>;
	/** Whether the caller may create rules and SLOs (alerts.manage). */
	canManageAlerts: boolean;
};

export function parseSelection(raw: unknown): ImportSelection {
	const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Obj) : {};
	const ids = (v: unknown) => (Array.isArray(v) ? Array.from(new Set(v.filter((x): x is string => typeof x === "string" && x.length <= 64))).slice(0, 1_000) : []);
	return { dashboards: ids(o.dashboards), monitors: ids(o.monitors), slos: ids(o.slos) };
}

const reasonOf = (err: unknown) => (err instanceof Error && (err as { status?: number }).status !== undefined && (err as { status?: number }).status! < 500 ? err.message : getMessage().MIG_IMPORT_ITEM_FAILED);

/** Saves what the selection names; each item fails alone, with its reason. */
export async function importPlan(plan: MigrationPlan, selection: ImportSelection, deps: ImportDeps): Promise<ImportResult> {
	const m = getMessage();
	const result: ImportResult = { dashboards: [], rules: [], slos: [], failed: [] };
	for (const d of plan.dashboards.filter((x) => selection.dashboards.includes(x.key))) {
		try {
			const { definition, skipped } = dashboardDefinition(d);
			if (!definition.panels.length) {
				result.failed.push({ what: "dashboard", name: d.title, reason: m.MIG_IMPORT_NO_PANELS });
				continue;
			}
			const created = await deps.createDashboard({ title: d.title, description: d.description || m.MIG_IMPORTED_DESCRIPTION(d.source === "grafana" ? "Grafana" : "Datadog"), definition });
			result.dashboards.push({ key: d.key, id: created.id, title: d.title, panels: definition.panels.length, skipped });
		} catch (err) {
			result.failed.push({ what: "dashboard", name: d.title, reason: isQueryDashboardError(err) ? err.message : reasonOf(err) });
		}
	}
	const wantsAlerts = selection.monitors.length || selection.slos.length;
	if (wantsAlerts && !deps.canManageAlerts) {
		result.failed.push({ what: "rules", name: m.MIG_MONITORS, reason: m.MIG_IMPORT_ALERTS_FORBIDDEN });
		return result;
	}
	for (const item of plan.monitors.filter((x) => selection.monitors.includes(x.id))) {
		if (item.status === "unsupported" || !item.rules.length) {
			result.failed.push({ what: "monitor", name: item.name, reason: item.reason ?? m.MIG_REASON_MONITOR_QUERY });
			continue;
		}
		for (const rule of item.rules) {
			try {
				const created = await deps.createRule({ ...rule, enabled: true, channelIds: [] });
				result.rules.push({ id: created.id, name: created.name, monitor: item.id });
			} catch (err) {
				result.failed.push({ what: "monitor", name: rule.name, reason: reasonOf(err) });
			}
		}
	}
	for (const item of plan.slos.filter((x) => selection.slos.includes(x.id))) {
		if (!item.slo) {
			result.failed.push({ what: "slo", name: item.name, reason: item.reason ?? m.MIG_REASON_SLO_RATIO });
			continue;
		}
		try {
			const created = await deps.createSlo({ ...item.slo });
			result.slos.push({ id: created.id, name: created.name });
		} catch (err) {
			result.failed.push({ what: "slo", name: item.name, reason: reasonOf(err) });
		}
	}
	return result;
}
