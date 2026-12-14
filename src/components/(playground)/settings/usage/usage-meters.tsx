"use client";

// SHIELD: usage metering — monitored people and production AI applications
// this month against what was bought (the self-hosted licence or the hosted
// plan), the 10% buffer, and the months before. Shown on Settings → Licence
// and Billing. Presentation only: GET /api/usage checks `billing.read`, and
// nothing here, or anywhere, refuses monitoring because of these counts.

import { useCallback, useEffect } from "react";
import { AlertTriangle, Gauge } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import getMessage from "@/constants/messages";
import type { MeterLevel, MeterStatus, UsageMeter, UsageView } from "@/lib/usage/shared";
import { USAGE_METERS } from "@/lib/usage/shared";
import { cn } from "@/lib/utils";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const LEVEL_TONE: Record<MeterLevel, string> = {
	unlimited: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
	ok: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300",
	warning: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200",
	limit: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200",
	beyond_buffer: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300",
};

const BAR_TONE: Record<MeterLevel, string> = {
	unlimited: "bg-stone-400 dark:bg-stone-500",
	ok: "bg-emerald-500 dark:bg-emerald-400",
	warning: "bg-amber-500 dark:bg-amber-400",
	limit: "bg-amber-600 dark:bg-amber-400",
	beyond_buffer: "bg-red-600 dark:bg-red-400",
};

function MeterRow({ meter, status }: { meter: UsageMeter; status: MeterStatus }) {
	const m = getMessage();
	// The bar's full width is the buffer's ceiling, so being inside the buffer reads as such.
	const width = status.ceiling ? Math.min(100, Math.round((status.used * 100) / status.ceiling)) : 0;
	return (
		<div className="flex flex-col gap-1.5" data-testid={`usage-meter-${meter}`}>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.USAGE_METER_LABEL(meter)}</span>
				<Badge variant="outline" className={cn("font-medium", LEVEL_TONE[status.level])}>
					{m.USAGE_LEVEL_LABEL(status.level)}
				</Badge>
			</div>
			<p className="text-sm text-stone-700 dark:text-stone-300">{m.USAGE_METER_VALUE(meter, status.used, status.allowed)}</p>
			{status.ceiling ? (
				<>
					<div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800" aria-hidden>
						<div className={cn("h-full rounded-full", BAR_TONE[status.level])} style={{ width: `${width}%` }} />
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.USAGE_METER_CEILING(status.ceiling)}</p>
				</>
			) : null}
		</div>
	);
}

/**
 * `hideOnError`: render nothing when usage cannot be read (a caller without
 * `billing.read` on a page others can open), instead of the retry card.
 */
export default function UsageMeters({ hideOnError = false }: { hideOnError?: boolean }) {
	const m = getMessage();
	const { data, error, fireRequest, isLoading } = useFetchWrapper<UsageView>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/usage", responseDataKey: "data" });
	}, [fireRequest]);
	useEffect(() => {
		load();
	}, [load]);

	if (isLoading && !data) {
		return <div className="h-48 w-full animate-pulse rounded-lg bg-stone-100 dark:bg-stone-900" aria-busy="true" />;
	}
	if (error && !data) {
		if (hideOnError) return null;
		return (
			<Card className="w-full">
				<CardContent className="flex items-center justify-between gap-4 pt-6">
					<p className="text-sm text-red-600 dark:text-red-400">{m.USAGE_LOAD_FAILED}</p>
					<Button type="button" variant="outline" onClick={load}>
						{m.USAGE_RETRY}
					</Button>
				</CardContent>
			</Card>
		);
	}
	if (!data) return null;

	const current = data.current;
	const over = USAGE_METERS.some((meter) => ["warning", "limit", "beyond_buffer"].includes(data.meters[meter].level));
	return (
		<Card className="w-full" data-testid="usage-meters">
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Gauge className="h-4 w-4" />
					{m.USAGE_TITLE(data.month)}
				</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.USAGE_DESCRIPTION}</p>
				{data.allowances.companyWide ? (
					<p className="text-sm text-stone-600 dark:text-stone-300">{m.USAGE_COMPANY_WIDE(data.allowances.companyWide)}</p>
				) : null}
				{data.measured.scope === "deployment" ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.USAGE_SCOPE_DEPLOYMENT}</p>
				) : null}
			</CardHeader>
			<CardContent className="flex flex-col gap-5">
				{!current ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.USAGE_NOT_YET}</p> : null}
				<div className="grid gap-5 sm:grid-cols-2">
					{USAGE_METERS.map((meter) => (
						<MeterRow key={meter} meter={meter} status={data.meters[meter]} />
					))}
				</div>
				<p className={cn("flex items-start gap-2 text-xs", over ? "text-amber-700 dark:text-amber-300" : "text-stone-500 dark:text-stone-400")}>
					{over ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
					{m.USAGE_BUFFER_NOTE(data.warnPercent, data.bufferPercent)}
				</p>
				{current ? (
					<dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
						<div className="flex flex-col gap-0.5">
							<dt className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.USAGE_BY_SOURCE_LABEL}</dt>
							<dd className="text-stone-900 dark:text-stone-100">{m.USAGE_BY_SOURCE(current.peopleBySource)}</dd>
						</div>
						<div className="flex flex-col gap-0.5">
							<dt className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.USAGE_UNATTRIBUTED_LABEL}</dt>
							<dd className="text-stone-900 dark:text-stone-100">{current.unattributedPeople.toLocaleString()}</dd>
						</div>
						<div className="flex flex-col gap-0.5">
							<dt className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.USAGE_CALLS_LABEL}</dt>
							<dd className="text-stone-900 dark:text-stone-100">{current.appCalls.toLocaleString()}</dd>
						</div>
						{/* SHIELD: application logs — measured only; no plan limits logs yet. */}
						<div className="flex flex-col gap-0.5" data-testid="usage-log-bytes">
							<dt className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.USAGE_LOGS_LABEL}</dt>
							<dd className="text-stone-900 dark:text-stone-100" title={m.USAGE_LOGS_HELP}>
								{typeof current.logBytes === "number" ? m.USAGE_LOG_BYTES(current.logBytes) : m.USAGE_LOGS_NOT_MEASURED}
							</dd>
						</div>
					</dl>
				) : null}
				{current && current.apps.length ? (
					<div className="flex flex-col gap-1">
						<span className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.USAGE_APPS_LABEL}</span>
						<ul className="flex flex-col gap-0.5 text-sm">
							{current.apps.slice(0, 10).map((app) => (
								<li key={app.name} className="flex justify-between gap-3 text-stone-700 dark:text-stone-300">
									<span className="truncate font-mono text-xs">{app.name}</span>
									<span className="shrink-0 tabular-nums">{m.USAGE_APP_CALLS(app.calls)}</span>
								</li>
							))}
						</ul>
					</div>
				) : null}
				{data.history.length ? (
					<div className="flex flex-col gap-1">
						<span className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.USAGE_HISTORY_TITLE}</span>
						<div className="overflow-x-auto">
							<table className="w-full text-left text-sm">
								<thead className="text-xs text-stone-500 dark:text-stone-400">
									<tr>
										<th className="py-1 pr-3 font-medium">{m.USAGE_HISTORY_MONTH}</th>
										<th className="py-1 pr-3 text-right font-medium">{m.USAGE_METER_LABEL("users")}</th>
										<th className="py-1 pr-3 text-right font-medium">{m.USAGE_METER_LABEL("apps")}</th>
										<th className="py-1 pr-3 text-right font-medium">{m.USAGE_CALLS_LABEL}</th>
										<th className="py-1 text-right font-medium">{m.USAGE_LOGS_HISTORY_LABEL}</th>
									</tr>
								</thead>
								<tbody className="text-stone-800 dark:text-stone-200">
									{data.history.map((row) => (
										<tr key={row.month} className="border-t border-stone-100 dark:border-stone-800">
											<td className="py-1 pr-3">{m.USAGE_MONTH_LABEL(row.month)}</td>
											<td className="py-1 pr-3 text-right tabular-nums">{row.monitoredPeople.toLocaleString()}</td>
											<td className="py-1 pr-3 text-right tabular-nums">{row.productionApps.toLocaleString()}</td>
											<td className="py-1 pr-3 text-right tabular-nums">{row.appCalls.toLocaleString()}</td>
											<td className="py-1 text-right tabular-nums">{typeof row.logBytes === "number" ? m.USAGE_LOG_BYTES(row.logBytes) : "—"}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</div>
				) : null}
			</CardContent>
		</Card>
	);
}
