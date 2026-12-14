"use client";

// SHIELD: query actions — "Create alert rule" and "Add to dashboard" on the
// Logs and Traces lists: registered in the query-action registry
// (lib/platform/filter-query/actions.ts), so they show in the filter bar and
// in the detail panel's action slot. A list mounts <QueryActionsHost /> once.
//
// What the caller may do is asked once (GET /api/telemetry/query-actions);
// an action they may not take is shown disabled with the reason. That is
// presentation only: the rules route and the panel route check the same
// permissions (alerts.manage; dashboard.update, and dashboard.create for a
// new dashboard).

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import getMessage from "@/constants/messages";
import { registerQueryAction } from "@/lib/platform/filter-query/actions";
import type { SharedQuery } from "@/lib/platform/filter-query/state";
import { alertPrefillHref, isQueryActionSignal, type QueryActionSignal } from "@/lib/platform/query-actions/alert-draft";
import AddToDashboardDialog from "./add-to-dashboard-dialog";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

export type QueryActionAccess = { createAlertRule: boolean; createDashboard: boolean; updateDashboard: boolean };

export const CREATE_ALERT_ACTION_ID = "shield360.query.create-alert-rule";
export const ADD_TO_DASHBOARD_ACTION_ID = "shield360.query.add-to-dashboard";

const NONE: QueryActionAccess = { createAlertRule: false, createDashboard: false, updateDashboard: false };

/** Why an action cannot be taken, or null when it can. */
export function alertDeniedReason(access: QueryActionAccess | null): string | null {
	const m = getMessage();
	if (!access) return m.QUERY_ACTION_CHECKING;
	return access.createAlertRule ? null : m.QUERY_ACTION_ALERT_DENIED;
}

export function dashboardDeniedReason(access: QueryActionAccess | null): string | null {
	const m = getMessage();
	if (!access) return m.QUERY_ACTION_CHECKING;
	return access.updateDashboard ? null : m.QUERY_ACTION_DASHBOARD_UPDATE_DENIED;
}

export default function QueryActionsHost() {
	const m = getMessage();
	const router = useRouter();
	// SHIELD: workspace isolation — alert rules and dashboards are Engineering's pages: elsewhere (Security's logs) the two actions are not offered.
	const inWorkspace = useWorkspaceHref();
	const alertsHere = inWorkspace("/alerts/rules") !== null;
	const dashboardsHere = inWorkspace("/dashboards") !== null;
	const [access, setAccess] = useState<QueryActionAccess | null>(null);
	const [panel, setPanel] = useState<{ query: SharedQuery; signal: QueryActionSignal } | null>(null);

	useEffect(() => {
		const controller = new AbortController();
		// A failed check (or no fetch at all) leaves every action disabled with its reason.
		Promise.resolve()
			.then(() => fetch("/api/telemetry/query-actions", { signal: controller.signal, cache: "no-store" }))
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok) throw new Error();
				setAccess({ createAlertRule: json.createAlertRule === true, createDashboard: json.createDashboard === true, updateDashboard: json.updateDashboard === true });
			})
			.catch(() => {
				if (!controller.signal.aborted) setAccess(NONE);
			});
		return () => controller.abort();
	}, []);

	useEffect(() => {
		const offAlert = registerQueryAction({
			id: CREATE_ALERT_ACTION_ID,
			label: m.QUERY_ACTION_CREATE_ALERT,
			placements: ["filter-bar", "detail-panel"],
			isAvailable: ({ query }) => alertsHere && isQueryActionSignal(query.signal),
			disabledReason: () => alertDeniedReason(access),
			run: ({ query }) => {
				if (!isQueryActionSignal(query.signal)) return;
				const href = inWorkspace(alertPrefillHref(query.signal, { clauses: query.clauses, time: query.time }));
				if (href) router.push(href);
			},
		});
		const offDashboard = registerQueryAction({
			id: ADD_TO_DASHBOARD_ACTION_ID,
			label: m.QUERY_ACTION_ADD_TO_DASHBOARD,
			placements: ["filter-bar", "detail-panel"],
			isAvailable: ({ query }) => dashboardsHere && isQueryActionSignal(query.signal),
			disabledReason: () => dashboardDeniedReason(access),
			run: ({ query }) => {
				if (isQueryActionSignal(query.signal)) setPanel({ query, signal: query.signal });
			},
		});
		return () => {
			offAlert();
			offDashboard();
		};
	}, [access, m, router, inWorkspace, alertsHere, dashboardsHere]);

	if (!panel || !access) return null;
	return <AddToDashboardDialog query={panel.query} signal={panel.signal} access={access} onClose={() => setPanel(null)} />;
}
