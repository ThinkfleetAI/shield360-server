import getMessage from "@/constants/messages";
import { DEFAULT_OPTIONS, type DashboardDefinition, type Panel, type Unit } from "@/lib/query-dashboards/definition";
import { promNameOf, serviceOf, type Cloud, type MetricSpec } from "./catalog";

// SHIELD: cloud metrics — the ready-made panels per cloud service. The Cloud
// page charts them in place, and "Save as dashboard" saves the same panels
// through the query dashboards API (Engineering, dashboard.create), so the
// page and a saved dashboard always agree. One time series per metric, a line
// per resource; a connection's panels read only its own account (AWS account,
// Google Cloud project) when it names one. Pure and client-safe.

const UNIT: Record<string, Unit> = { "%": "percent", By: "bytes", s: "seconds", ms: "milliseconds" };

/** Which account's metrics a connection's panels read: the label values of `account`, empty for all. */
export type DashboardScope = { accounts?: readonly string[]; connectionName?: string };

/** PromQL label values are quoted strings: escape what would end them. */
const quote = (value: string) => value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

function matcherOf(accounts: readonly string[] | undefined): string {
	const list = (accounts || []).filter(Boolean);
	if (!list.length) return "";
	if (list.length === 1) return `{account="${quote(list[0])}"}`;
	return `{account=~"${list.map((a) => quote(a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("|")}"}`;
}

function panelOf(metric: MetricSpec, index: number, matcher: string): Panel {
	const m = getMessage();
	const name = promNameOf(metric.name);
	// Shares (0..1) are shown as percents.
	const share = metric.unit === "1" && /utilization/.test(metric.name);
	const expr = share ? `max by (resource) (${name}${matcher}) * 100` : `max by (resource) (${name}${matcher})`;
	return {
		id: `cloud-${index}`,
		title: m.CLOUD_METRICS_METRIC_LABEL(metric.name),
		description: metric.name,
		type: "query",
		viz: "timeseries",
		query: { queries: [{ name: "A", type: "promql", expr }], formulas: [] },
		options: { ...DEFAULT_OPTIONS, unit: share ? "percent" : UNIT[metric.unit] || "none", legend: "{{resource}}" },
		timeOverride: null,
		grid: { x: (index % 2) * 6, y: Math.floor(index / 2) * 9, w: 6, h: 9 },
	};
}

export const serviceLabelOf = (cloud: Cloud, serviceId: string) => getMessage().CLOUD_METRICS_SERVICE_LABELS[`${cloud}.${serviceId}`] || serviceId;

/** The title a saved dashboard for this service (and connection) gets. */
export function cloudDashboardTitle(cloud: Cloud, serviceId: string, connectionName?: string): string {
	return getMessage().CLOUD_METRICS_DASHBOARD_TITLE(serviceLabelOf(cloud, serviceId), connectionName);
}

/** The dashboard for one service: title, description and definition; null for a service that does not exist. */
export function cloudDashboard(cloud: Cloud, serviceId: string, scope: DashboardScope = {}): { title: string; description: string; definition: DashboardDefinition } | null {
	const service = serviceOf(cloud, serviceId);
	if (!service) return null;
	const m = getMessage();
	const label = serviceLabelOf(cloud, serviceId);
	const matcher = matcherOf(scope.accounts);
	return {
		title: cloudDashboardTitle(cloud, serviceId, scope.connectionName),
		description: m.CLOUD_METRICS_DASHBOARD_DESCRIPTION(label),
		definition: { version: 1, time: "6h", panels: service.metrics.map((metric, i) => panelOf(metric, i, matcher)), variables: [] },
	};
}

/**
 * A dashboard already saved for this connection and service: the one with its
 * title, or one saved before titles named the connection (the service alone),
 * so saving twice links to the first instead of making a copy.
 */
export function findSavedDashboard<T extends { id: string; title: string }>(dashboards: readonly T[], cloud: Cloud, serviceId: string, connectionName?: string): T | null {
	const titles = [cloudDashboardTitle(cloud, serviceId, connectionName), cloudDashboardTitle(cloud, serviceId)];
	for (const title of titles) {
		const found = dashboards.find((d) => d.title === title);
		if (found) return found;
	}
	return null;
}
