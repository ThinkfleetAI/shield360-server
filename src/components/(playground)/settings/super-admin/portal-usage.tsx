"use client";

/**
 * SHIELD: usage reporting — Settings → Super admin → Portal customers →
 * Usage. Per customer and registered install: what the licence covers
 * against what the install reported, the last report, a true-up flag (a
 * month this quarter or last past licensed + 10%) and a stale flag (no
 * report for 35 days), and resetting a pinned report key for a reinstalled
 * install. Presentation only: /api/admin/portal/usage checks the platform
 * administrator itself.
 */

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, Failed, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import { issuerApi, IssuerApiError } from "@/components/(playground)/settings/super-admin/license-issuer";
import getMessage from "@/constants/messages";
import type { CustomerUsageView, DeploymentUsageView, QuarterTrueUp } from "@/lib/usage/reporting-shared";

type Load = { state: "loading" } | { state: "forbidden"; message: string } | { state: "error"; message: string } | { state: "ready"; data: CustomerUsageView[] };

const FLAG_DUE = "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300";
const FLAG_STALE = "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200";
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "—");
const count = (value: number | null) => (value === null ? "—" : value.toLocaleString());

function QuarterCell({ quarter }: { quarter: QuarterTrueUp }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-0.5 text-xs">
			<span className="font-medium text-stone-700 dark:text-stone-300">{quarter.quarter}</span>
			<span className={quarter.peopleOver ? "text-red-700 dark:text-red-300" : "text-stone-600 dark:text-stone-400"}>
				{m.PORTAL_USAGE_ADMIN_PEAK("users", count(quarter.peakPeople), count(quarter.peopleCeiling))}
			</span>
			<span className={quarter.appsOver ? "text-red-700 dark:text-red-300" : "text-stone-600 dark:text-stone-400"}>
				{m.PORTAL_USAGE_ADMIN_PEAK("apps", count(quarter.peakApps), count(quarter.appsCeiling))}
			</span>
		</div>
	);
}

function DeploymentRow({ customer, deployment, onReset }: { customer: CustomerUsageView; deployment: DeploymentUsageView; onReset: () => void }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const reset = async () => {
		if (!window.confirm(m.PORTAL_USAGE_ADMIN_RESET_CONFIRM(deployment.deploymentId))) return;
		setBusy(true);
		try {
			await issuerApi(`/api/admin/portal/usage/keys/${encodeURIComponent(deployment.id)}`, { method: "DELETE" });
			toast.success(m.PORTAL_USAGE_ADMIN_RESET_DONE);
			onReset();
		} catch (error) {
			toast.error(error instanceof Error ? error.message : m.PORTAL_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return (
		<tr className="border-t border-stone-100 align-top dark:border-stone-800" data-testid={`portal-usage-row-${deployment.id}`}>
			<td className="px-3 py-2">
				<div className="font-medium text-stone-900 dark:text-stone-100">{customer.name}</div>
				<div className="text-xs text-stone-600 dark:text-stone-400">{deployment.name}</div>
				<div className="font-mono text-xs text-stone-500">{deployment.deploymentId}</div>
			</td>
			<td className="px-3 py-2 text-xs text-stone-700 dark:text-stone-300">
				<div>{m.PORTAL_USAGE_ADMIN_LICENSED("users", count(deployment.licensed.users))}</div>
				<div>{m.PORTAL_USAGE_ADMIN_LICENSED("apps", count(deployment.licensed.apps))}</div>
				{deployment.licensed.licenseId ? <div className="font-mono text-stone-500">{deployment.licensed.licenseId}</div> : null}
			</td>
			<td className="px-3 py-2 text-xs text-stone-700 dark:text-stone-300">
				{deployment.latest ? (
					<>
						<div>{m.USAGE_MONTH_LABEL(deployment.latest.month)}</div>
						<div>{m.PORTAL_USAGE_ADMIN_LICENSED("users", count(deployment.latest.monitoredPeople))}</div>
						<div>{m.PORTAL_USAGE_ADMIN_LICENSED("apps", count(deployment.latest.productionApps))}</div>
					</>
				) : (
					m.PORTAL_USAGE_ADMIN_NONE
				)}
			</td>
			<td className="px-3 py-2">
				<div className="flex flex-col gap-2">
					{deployment.quarters.map((quarter) => (
						<QuarterCell key={quarter.quarter} quarter={quarter} />
					))}
				</div>
			</td>
			<td className="px-3 py-2 text-xs text-stone-700 dark:text-stone-300">
				<div>{day(deployment.lastReceivedAt)}</div>
				{deployment.lastSource ? <div className="text-stone-500">{m.PORTAL_USAGE_SOURCE(deployment.lastSource)}</div> : null}
			</td>
			<td className="px-3 py-2">
				<div className="flex flex-col items-start gap-1">
					{deployment.trueUpDue ? (
						<Badge variant="outline" className={FLAG_DUE}>
							{m.PORTAL_USAGE_ADMIN_TRUE_UP_DUE}
						</Badge>
					) : null}
					{deployment.stale ? (
						<Badge variant="outline" className={FLAG_STALE}>
							{m.PORTAL_USAGE_ADMIN_STALE}
						</Badge>
					) : null}
					{!deployment.trueUpDue && !deployment.stale ? <span className="text-xs text-stone-500">{m.PORTAL_USAGE_ADMIN_OK}</span> : null}
				</div>
			</td>
			<td className="px-3 py-2 text-xs">
				{deployment.keyFingerprint ? (
					<div className="flex flex-col items-start gap-1">
						<span className="font-mono text-stone-600 dark:text-stone-400">{deployment.keyFingerprint}</span>
						<Button type="button" size="sm" variant="outline" disabled={busy} onClick={reset}>
							{m.PORTAL_USAGE_ADMIN_RESET_KEY}
						</Button>
					</div>
				) : (
					<span className="text-stone-500">{m.PORTAL_USAGE_ADMIN_NO_KEY}</span>
				)}
			</td>
		</tr>
	);
}

export default function PortalUsageAdmin() {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const reload = useCallback(() => {
		setLoad({ state: "loading" });
		issuerApi<CustomerUsageView[]>("/api/admin/portal/usage")
			.then((data) => setLoad({ state: "ready", data }))
			.catch((error: unknown) => {
				const message = error instanceof Error ? error.message : m.PORTAL_LOAD_FAILED;
				setLoad(error instanceof IssuerApiError && error.status === 403 ? { state: "forbidden", message } : { state: "error", message });
			});
	}, [m.PORTAL_LOAD_FAILED]);
	useEffect(() => {
		reload();
	}, [reload]);

	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={reload} />;
	const rows = load.data.flatMap((customer) => customer.deployments.map((deployment) => ({ customer, deployment })));
	if (!rows.length) return <Empty>{m.PORTAL_USAGE_ADMIN_EMPTY}</Empty>;
	return (
		<div className="flex flex-col gap-2">
			<p className="text-sm text-stone-600 dark:text-stone-400">{m.PORTAL_USAGE_ADMIN_DESCRIPTION}</p>
			<div className="overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800">
				<table className="w-full text-left text-sm" data-testid="portal-usage-admin">
					<thead className="bg-stone-50 text-xs text-stone-500 dark:bg-stone-900 dark:text-stone-400">
						<tr>
							<th className="px-3 py-2 font-medium">{m.PORTAL_USAGE_ADMIN_COL_CUSTOMER}</th>
							<th className="px-3 py-2 font-medium">{m.PORTAL_USAGE_ADMIN_COL_LICENSED}</th>
							<th className="px-3 py-2 font-medium">{m.PORTAL_USAGE_ADMIN_COL_LATEST}</th>
							<th className="px-3 py-2 font-medium">{m.PORTAL_USAGE_ADMIN_COL_QUARTERS}</th>
							<th className="px-3 py-2 font-medium">{m.PORTAL_USAGE_ADMIN_COL_LAST_REPORT}</th>
							<th className="px-3 py-2 font-medium">{m.PORTAL_USAGE_ADMIN_COL_FLAGS}</th>
							<th className="px-3 py-2 font-medium">{m.PORTAL_USAGE_ADMIN_COL_KEY}</th>
						</tr>
					</thead>
					<tbody>
						{rows.map(({ customer, deployment }) => (
							<DeploymentRow key={deployment.id} customer={customer} deployment={deployment} onReset={reload} />
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
}
