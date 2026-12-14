"use client";

/**
 * Costs → Actual vs estimate.
 *
 * The vendors' bills beside Shield360's estimate, on the same basis, by
 * vendor, model, day and person, with a variance and the reasons a gap
 * exists. The bill is the figure to repeat; the estimate is what explains it.
 */

import { useCallback, useEffect } from "react";
import { Scale } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { Reconciliation, Side } from "@/lib/platform/spend/reconcile";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

function money(value: number, currency = "USD"): string {
	return value.toLocaleString(undefined, { style: "currency", currency, maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2 });
}

function pct(value: number | null): string {
	if (value === null) return "—";
	return `${value > 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;
}

function varianceTone(side: Side): string {
	if (side.variancePct === null) return "text-stone-500 dark:text-stone-400";
	if (Math.abs(side.variancePct) <= 0.1) return "text-emerald-700 dark:text-emerald-300";
	if (Math.abs(side.variancePct) <= 0.3) return "text-amber-700 dark:text-amber-300";
	return "text-red-700 dark:text-red-300";
}

const TH = "px-3 py-2 text-left font-medium";
const TD = "px-3 py-1.5";

function SideTable<T extends Side>({
	head,
	rows,
	first,
	currency,
}: {
	head: string;
	rows: T[];
	first: (row: T) => React.ReactNode;
	currency: string;
}) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-xs">
				<thead>
					<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800">
						<th className={TH}>{head}</th>
						<th className={`${TH} text-right`}>{m.RECONCILE_COL_ACTUAL}</th>
						<th className={`${TH} text-right`}>{m.RECONCILE_COL_ESTIMATE}</th>
						<th className={`${TH} text-right`}>{m.RECONCILE_COL_VARIANCE}</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row, i) => (
						<tr key={i} className="border-b border-stone-100 last:border-0 dark:border-stone-900">
							<td className={TD}>{first(row)}</td>
							<td className={`${TD} text-right tabular-nums`}>{money(row.actual, currency)}</td>
							<td className={`${TD} text-right tabular-nums text-stone-600 dark:text-stone-300`}>{money(row.estimate, currency)}</td>
							<td className={`${TD} text-right tabular-nums font-medium ${varianceTone(row)}`}>
								{money(row.variance, currency)} <span className="text-[11px] font-normal">({pct(row.variancePct)})</span>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function Reconciliation() {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<Reconciliation>();

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify(getFilterParamsForDashboard(filter)),
			requestType: "POST",
			url: "/api/costs/reconcile",
			responseDataKey: "data",
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter.timeLimit.start, filter.timeLimit.end]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	if (error) {
		return <p className="text-sm text-red-700 dark:text-red-300">{String(error)}</p>;
	}
	if (!data) {
		return <IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />;
	}
	const c = data.currency;

	return (
		<div className="flex flex-col gap-4">
			<div className="grid gap-3 grid-cols-1 sm:grid-cols-2 lg:grid-cols-4">
				<ValueTile href="#reconcile-vendor" label={m.RECONCILE_TILE_ACTUAL} value={money(data.api.actual, c)} hint={m.RECONCILE_TILE_ACTUAL_HELP} />
				<ValueTile href="#reconcile-vendor"
					label={m.RECONCILE_TILE_ESTIMATE}
					value={money(data.api.estimate, c)}
					hint={m.RECONCILE_TILE_ESTIMATE_HELP(money(data.estimateParts.collectorCharged, c), money(data.estimateParts.sdkApps, c), money(data.estimateParts.platform, c))}
				/>
				<ValueTile href="#reconcile-reasons" label={m.RECONCILE_TILE_VARIANCE} value={`${money(data.api.variance, c)} (${pct(data.api.variancePct)})`} hint={m.RECONCILE_TILE_VARIANCE_HELP} tone={varianceTone(data.api)} />
				<ValueTile href="/costs?tab=subscriptions"
					label={m.RECONCILE_TILE_SEATS}
					value={money(data.seats.actual, c)}
					hint={m.RECONCILE_TILE_SEATS_HELP(money(data.seats.configured, c), money(data.seats.variance, c))}
				/>
			</div>

			{!data.connected ? (
				<div className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
					{m.RECONCILE_NOT_CONNECTED}
				</div>
			) : null}

			<Panel id="reconcile-reasons" title={m.RECONCILE_REASONS_TITLE}>
				<ul className="grid gap-2 text-sm sm:grid-cols-2">
					<li className="flex items-baseline justify-between gap-3">
						<span className="text-stone-600 dark:text-stone-300">{m.RECONCILE_REASON_UNSEEN_KEYS(data.reasons.unseenKeys)}</span>
						<span className="tabular-nums">{money(data.reasons.unseenKeySpend, c)}</span>
					</li>
					<li className="flex items-baseline justify-between gap-3">
						<span className="text-stone-600 dark:text-stone-300">{m.RECONCILE_REASON_UNKEYED}</span>
						<span className="tabular-nums">{money(data.reasons.unkeyedSpend, c)}</span>
					</li>
					<li className="flex items-baseline justify-between gap-3">
						<span className="text-stone-600 dark:text-stone-300">{m.RECONCILE_REASON_UNTRACKED}</span>
						<span className="tabular-nums">{money(data.reasons.untrackedValue, c)}</span>
					</li>
					<li className="flex items-baseline justify-between gap-3">
						<span className="text-stone-600 dark:text-stone-300">{m.RECONCILE_REASON_UNPRICED}</span>
						<span className="tabular-nums">{data.reasons.unpricedResponses.toLocaleString()}</span>
					</li>
					<li className="flex items-baseline justify-between gap-3">
						<span className="text-stone-600 dark:text-stone-300">{m.RECONCILE_REASON_UNKNOWN_KEYS}</span>
						<span className="tabular-nums">{data.reasons.unknownKeys.toLocaleString()}</span>
					</li>
				</ul>
				<p className="mt-3 text-xs text-stone-500 dark:text-stone-400">{m.RECONCILE_BASIS_NOTE}</p>
			</Panel>

			<div className="grid gap-4 lg:grid-cols-2">
				<Panel id="reconcile-vendor" title={m.RECONCILE_BY_VENDOR}>
					<SideTable head={m.RECONCILE_COL_VENDOR} rows={data.byVendor} first={(row) => row.label} currency={c} />
					<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.RECONCILE_VENDOR_NOTE}</p>
				</Panel>
				<Panel title={m.RECONCILE_BY_MODEL}>
					<SideTable
						head={m.RECONCILE_COL_MODEL}
						rows={data.byModel}
						first={(row) => (
							<div>
								<div className="font-medium text-stone-800 dark:text-stone-200">{row.family || m.RECONCILE_NO_MODEL}</div>
								{row.actualItems.length || row.estimateModels.length ? (
									<div className="text-[11px] text-stone-500 dark:text-stone-400">{[...row.actualItems, ...row.estimateModels].slice(0, 4).join(" · ")}</div>
								) : null}
							</div>
						)}
						currency={c}
					/>
				</Panel>
			</div>

			<Panel title={m.RECONCILE_BY_PERSON}>
				{data.byPerson.length ? (
					<SideTable head={m.RECONCILE_COL_PERSON} rows={data.byPerson} first={(row) => <EntityLink kind="person" name={row.userName} />} currency={c} />
				) : (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.RECONCILE_NO_PEOPLE}</p>
				)}
			</Panel>

			<Panel id="reconcile-day" title={m.RECONCILE_BY_DAY}>
				<SideTable head={m.RECONCILE_COL_DAY} rows={data.byDay} first={(row) => row.day} currency={c} />
			</Panel>

			<p className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
				<Scale className="h-3.5 w-3.5" />
				{m.RECONCILE_FOOTNOTE}
			</p>
		</div>
	);
}
