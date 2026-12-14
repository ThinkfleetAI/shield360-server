"use client";

// SHIELD: cloud metrics — a connection's data on the Cloud page: a tab per
// service it reads, and that service's ready-made charts (the same panels
// "Save as dashboard" saves, from lib/platform/cloud-metrics/dashboards.ts),
// each opening its query in Query. Saving keeps a link to the saved
// dashboard; one already saved for this connection and service is linked
// instead of saved again.

import { useMemo, useState } from "react";
import Link from "next/link";
import { LayoutDashboard } from "lucide-react";
import { createDashboard, type DashboardSummary } from "@/components/(playground)/query-dashboards/api";
import PanelCard, { type PanelActions } from "@/components/(playground)/query-dashboards/panel-card";
import { usePanelData } from "@/components/(playground)/query-dashboards/use-panel-data";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { ConnectionView } from "@/lib/platform/cloud-metrics/crud";
import { cloudDashboard, findSavedDashboard, serviceLabelOf } from "@/lib/platform/cloud-metrics/dashboards";
import { accountsOf, lastPullOf, placesOf, serviceIsEmpty, servicesOf } from "@/lib/platform/cloud-metrics/status";
import type { Panel } from "@/lib/query-dashboards/definition";
import type { RequestQueue } from "@/lib/query-dashboards/loading";
import type { RangeId } from "@/lib/query-dashboards/time";
import { HINT } from "./parts";

export const DASHBOARDS_PATH = "/telemetry/dashboards";

const NO_ACTIONS: PanelActions = { onEditQuery: () => undefined, onRename: () => undefined, onDuplicate: () => undefined, onDelete: () => undefined, onViz: () => undefined, onTime: () => undefined, onNudge: () => undefined };

export type SavedDashboards = { list: DashboardSummary[]; canCreate: boolean; loaded: boolean };

function Chart({ panel, range, refreshKey, queue }: { panel: Panel; range: RangeId; refreshKey: number; queue: RequestQueue }) {
	const { state, retry } = usePanelData({ query: panel.type === "query" ? panel.query : { queries: [], formulas: [] }, range, variables: [], selection: {}, options: {}, refreshKey, queue });
	return (
		<div className="h-72" data-testid="cloud-chart">
			<PanelCard panel={panel} state={state} retry={retry} editing={false} actions={NO_ACTIONS} />
		</div>
	);
}

function SaveAsDashboard({ connection, service, dashboards, onSaved }: { connection: ConnectionView; service: string; dashboards: SavedDashboards; onSaved: (d: DashboardSummary) => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const existing = findSavedDashboard(dashboards.list, connection.cloud, service, connection.name);
	if (existing) {
		return (
			<p role="status" className="flex items-center gap-1.5 text-sm text-text-secondary" data-testid="cloud-saved-dashboard">
				<LayoutDashboard aria-hidden="true" className="size-4 text-fg-quaternary" />
				{m.CLOUD_METRICS_SAVED_TO}
				<Link className="font-semibold text-brand-secondary hover:underline" href={`${DASHBOARDS_PATH}?board=${encodeURIComponent(existing.id)}`}>
					{existing.title}
				</Link>
			</p>
		);
	}
	const save = async () => {
		const board = cloudDashboard(connection.cloud, service, { accounts: accountsOf(connection), connectionName: connection.name });
		if (!board) return;
		setBusy(true);
		setError("");
		const r = await createDashboard("engineering", board);
		setBusy(false);
		if (!r.ok) return setError(r.err);
		onSaved(r.data);
	};
	return (
		<div className="flex flex-col items-end gap-1">
			<Button
				size="sm"
				color="secondary"
				iconLeading={LayoutDashboard}
				isLoading={busy}
				isDisabled={!dashboards.loaded || !dashboards.canCreate}
				onPress={() => void save()}
			>
				{m.CLOUD_METRICS_SAVE_DASHBOARD}
			</Button>
			{dashboards.loaded && !dashboards.canCreate ? <span className={HINT}>{m.CLOUD_METRICS_SAVE_DASHBOARD_DENIED}</span> : null}
			{error ? (
				<span role="alert" className="text-xs text-error-primary">
					{error}
				</span>
			) : null}
		</div>
	);
}

export default function ServicePanels({
	connection,
	range,
	refreshKey,
	queue,
	dashboards,
	onDashboardSaved,
	emptyNote,
}: {
	connection: ConnectionView;
	range: RangeId;
	refreshKey: number;
	queue: RequestQueue;
	dashboards: SavedDashboards;
	onDashboardSaved: (d: DashboardSummary) => void;
	/** What to show in a service's tab when its last pull found nothing (the opt-in fix). */
	emptyNote?: (service: string) => React.ReactNode;
}) {
	const m = getMessage();
	const c = connection;
	const services = servicesOf(c);
	const [picked, setPicked] = useState(services[0] || "");
	const service = services.includes(picked) ? picked : services[0] || "";
	const pull = lastPullOf(c);
	const accounts = accountsOf(c);
	const board = useMemo(() => (service ? cloudDashboard(c.cloud, service, { accounts, connectionName: c.name }) : null), [c.cloud, c.name, service, accounts.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
	const tabId = (s: string) => `cloud-${c.id.replace(/[^A-Za-z0-9-]/g, "-")}-${s}`;

	if (!services.length || !board) return null;
	const empty = serviceIsEmpty(c, service);

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-end justify-between gap-3 border-b border-border-secondary">
				<div role="tablist" aria-label={m.CLOUD_METRICS_SERVICES_TABS(c.name)} className="-mb-px flex flex-wrap gap-1">
					{services.map((s) => {
						const on = s === service;
						const count = pull?.byService?.[s];
						return (
							<button
								key={s}
								id={tabId(s)}
								type="button"
								role="tab"
								aria-selected={on}
								aria-controls={`${tabId(s)}-panel`}
								onClick={() => setPicked(s)}
								className={`flex items-center gap-1.5 border-b-2 px-3 pt-1 pb-2.5 text-sm font-semibold outline-focus-ring focus-visible:outline-2 ${
									on ? "border-brand text-brand-secondary" : "border-transparent text-quaternary hover:border-border-primary hover:text-text-secondary"
								}`}
							>
								{serviceLabelOf(c.cloud, s)}
								{typeof count === "number" ? (
									<Badge size="sm" type="pill-color" color={on ? "brand" : "gray"}>
										{count}
									</Badge>
								) : null}
							</button>
						);
					})}
				</div>
				<div className="pb-2">
					<SaveAsDashboard connection={c} service={service} dashboards={dashboards} onSaved={onDashboardSaved} />
				</div>
			</div>
			<div role="tabpanel" id={`${tabId(service)}-panel`} aria-labelledby={tabId(service)}>
				{empty ? (
					<div className="flex flex-col gap-3 rounded-xl border border-dashed border-border-primary p-6 text-center" data-testid="cloud-service-empty">
						<p className="text-sm font-semibold text-text-primary">{m.CLOUD_METRICS_SERVICE_EMPTY_TITLE(serviceLabelOf(c.cloud, service))}</p>
						<p className="text-sm text-tertiary">{m.CLOUD_METRICS_SERVICE_EMPTY_BODY(placesOf(c).join(", "))}</p>
						{emptyNote?.(service)}
					</div>
				) : (
					<div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
						{board.definition.panels.map((panel) => (
							<Chart key={`${service}-${panel.id}`} panel={panel} range={range} refreshKey={refreshKey} queue={queue} />
						))}
					</div>
				)}
			</div>
		</div>
	);
}
