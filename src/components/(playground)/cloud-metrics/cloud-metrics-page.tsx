"use client";

/**
 * SHIELD: cloud metrics — Engineering → Infrastructure → Cloud. The page is
 * the cloud data itself: for each connection (AWS CloudWatch, Azure Monitor,
 * Google Cloud Monitoring) a status strip, the fix for anything its last pull
 * could not read, and a tab per service with ready-made charts over the
 * chosen time range, each opening its query in Query. "Add connection" (and
 * Edit) opens the connection dialog: cloud, services, the copyable
 * least-privilege access setup, test and start. A role that may not manage
 * connections sees the data and no change controls; the server enforces it.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { Cloud as CloudIcon, Plus, RefreshCw } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Failed, Forbidden, Loading, useAlertsData } from "@/components/(playground)/alerts/parts";
import { listDashboards, type DashboardSummary } from "@/components/(playground)/query-dashboards/api";
import { Button } from "@/components/base/buttons/button";
import { Select } from "@/components/base/select/select";
import getMessage from "@/constants/messages";
import { CLOUDS, type Cloud } from "@/lib/platform/cloud-metrics/catalog";
import type { ConnectionView } from "@/lib/platform/cloud-metrics/crud";
import { createRequestQueue } from "@/lib/query-dashboards/loading";
import { RANGE_IDS, type RangeId } from "@/lib/query-dashboards/time";
import ConnectionDialog, { type Step } from "./connection-dialog";
import ConnectionSection from "./connection-section";
import { API, CloudMark } from "./parts";
import type { SavedDashboards } from "./service-panels";

const TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";

type ListData = { connections: ConnectionView[]; awsPrincipalArn: string | null; canManage: boolean };
type DialogState = { connection: ConnectionView | null; step?: Step; cloud?: Cloud } | null;

function EmptyState({ canManage, onPick }: { canManage: boolean; onPick: (cloud: Cloud) => void }) {
	const m = getMessage();
	return (
		<div className="flex flex-col items-center gap-5 rounded-xl border border-dashed border-border-primary bg-bg-primary px-6 py-12 text-center" data-testid="cloud-empty">
			<span className="flex size-12 items-center justify-center rounded-full bg-bg-secondary text-fg-quaternary">
				<CloudIcon aria-hidden="true" className="size-6" />
			</span>
			<div className="flex max-w-lg flex-col gap-1">
				<p className="text-md font-semibold text-text-primary">{m.CLOUD_METRICS_EMPTY_TITLE}</p>
				<p className="text-sm text-tertiary">{canManage ? m.CLOUD_METRICS_EMPTY : m.CLOUD_METRICS_EMPTY_READ_ONLY}</p>
			</div>
			{canManage ? (
				<div className="grid w-full max-w-2xl grid-cols-1 gap-3 sm:grid-cols-3">
					{CLOUDS.map((c) => (
						<button
							key={c}
							type="button"
							onClick={() => onPick(c)}
							className="flex items-center gap-3 rounded-xl p-3 text-left ring-1 ring-border-secondary outline-focus-ring transition hover:bg-primary_hover focus-visible:outline-2"
						>
							<CloudMark cloud={c} />
							<span className="flex flex-col">
								<span className="text-sm font-semibold text-text-primary">{m.CLOUD_METRICS_CONNECT_CLOUD(m.CLOUD_METRICS_CLOUD_NAMES[c])}</span>
								<span className="text-xs text-tertiary">{m.CLOUD_METRICS_CLOUD_SOURCES[c]}</span>
							</span>
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}

export default function CloudMetricsPage() {
	const m = getMessage();
	const [load, reload, update] = useAlertsData<ListData>(API);
	const [dialog, setDialog] = useState<DialogState>(null);
	const [range, setRange] = useState<RangeId>("6h");
	const [refreshKey, setRefreshKey] = useState(0);
	const [dashboards, setDashboards] = useState<SavedDashboards>({ list: [], canCreate: false, loaded: false });
	const queue = useMemo(() => createRequestQueue(), []);
	const ready = load.state === "ready";

	// Saved dashboards, to link a service's charts to the dashboard already saved for them.
	useEffect(() => {
		if (!ready) return;
		let live = true;
		listDashboards("engineering").then((r) => {
			if (!live) return;
			setDashboards(r.ok ? { list: r.data.dashboards, canCreate: r.data.canCreate, loaded: true } : { list: [], canCreate: false, loaded: true });
		});
		return () => {
			live = false;
		};
	}, [ready]);

	const replace = useCallback(
		(next: ConnectionView) =>
			update((d) => (d.connections.some((x) => x.id === next.id) ? { ...d, connections: d.connections.map((x) => (x.id === next.id ? next : x)) } : { ...d, connections: [...d.connections, next] })),
		[update]
	);
	const drop = (id: string) => update((d) => ({ ...d, connections: d.connections.filter((x) => x.id !== id) }));
	const addSaved = (d: DashboardSummary) => setDashboards((s) => ({ ...s, list: [d, ...s.list] }));

	const canManage = ready && load.data.canManage;
	const hasConnections = ready && load.data.connections.length > 0;

	const body = () => {
		if (load.state === "loading") return <Loading />;
		if (load.state === "forbidden") return <Forbidden message={load.message} />;
		if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
		const { connections, awsPrincipalArn } = load.data;
		return (
			<>
				{!canManage ? (
					<p className="rounded-lg bg-bg-secondary px-4 py-3 text-sm text-text-secondary" data-testid="cloud-read-only">
						{m.CLOUD_METRICS_READ_ONLY}
					</p>
				) : null}
				{!connections.length ? <EmptyState canManage={canManage} onPick={(cloud) => setDialog({ connection: null, cloud })} /> : null}
				{connections.map((c) => (
					<ConnectionSection
						key={c.id}
						connection={c}
						canManage={canManage}
						awsPrincipalArn={awsPrincipalArn}
						range={range}
						refreshKey={refreshKey}
						queue={queue}
						dashboards={dashboards}
						onDashboardSaved={addSaved}
						onEdit={(step) => setDialog({ connection: c, step })}
						onChanged={replace}
						onRemoved={() => drop(c.id)}
					/>
				))}
				<p className="text-xs text-tertiary">{m.CLOUD_METRICS_WHERE_DATA_GOES}</p>
			</>
		);
	};

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.CLOUD_METRICS_EYEBROW}
				title={m.CLOUD_METRICS_TITLE}
				description={m.CLOUD_METRICS_DESCRIPTION}
				icon={<CloudIcon className="h-4 w-4" />}
				tone={TONE}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						{hasConnections ? (
							<>
								<div className="w-44">
									<Select size="sm" aria-label={m.QE_RANGE} selectedKey={range} onSelectionChange={(k) => k && setRange(String(k) as RangeId)} items={RANGE_IDS.map((r) => ({ id: r, label: m.QE_RANGE_LABEL[r] }))}>
										{(item) => <Select.Item id={item.id}>{item.label}</Select.Item>}
									</Select>
								</div>
								<Button size="sm" color="secondary" iconLeading={RefreshCw} aria-label={m.CLOUD_METRICS_REFRESH} onPress={() => setRefreshKey((k) => k + 1)} />
							</>
						) : null}
						{ready ? (
							<Button size="sm" color="primary" iconLeading={Plus} isDisabled={!canManage} onPress={() => setDialog({ connection: null })}>
								{m.CLOUD_METRICS_ADD}
							</Button>
						) : null}
					</div>
				}
			/>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">{body()}</div>
			{dialog && ready ? (
				<ConnectionDialog
					key={dialog.connection?.id || "new"}
					connection={dialog.connection}
					initialStep={dialog.step}
					initialCloud={dialog.cloud}
					awsPrincipalArn={load.data.awsPrincipalArn}
					onSaved={replace}
					onClose={() => setDialog(null)}
				/>
			) : null}
		</div>
	);
}
