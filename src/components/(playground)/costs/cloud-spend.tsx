"use client";

/**
 * Costs → Cloud.
 *
 * What AWS, Azure and Google Cloud billed for everything, not only AI, with
 * the AI share called out, by provider, service, project and day. Cloud
 * connectors share the costs table with the AI vendors but never appear in
 * the AI figures; this is their screen.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Cloud } from "lucide-react";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, ValueTile } from "@/components/(playground)/compliance/parts";
import { Badge } from "@/components/ui/badge";
import getMessage from "@/constants/messages";
import type { CloudSpend, CloudTrend } from "@/lib/platform/spend/cloud-read";
import { CLOUD_RANGES, DEFAULT_CLOUD_RANGE } from "@/lib/platform/spend/cloud-range";
import CloudTrendSection from "@/components/(playground)/costs/cloud-trend";
import { spendTypeLabel } from "@/lib/platform/connectors/spend/descriptors";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

function money(value: number, currency = "USD"): string {
	return value.toLocaleString(undefined, { style: "currency", currency, maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2 });
}

const TH = "px-3 py-2 text-left font-medium";
const TD = "px-3 py-1.5";

function Rows({ head, rows, currency }: { head: string[]; rows: { cells: React.ReactNode[]; amount: number }[]; currency: string }) {
	return (
		<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
			<table className="w-full text-xs">
				<thead>
					<tr className="border-b border-stone-200 text-stone-500 dark:border-stone-800">
						{head.map((h) => (
							<th key={h} className={TH}>
								{h}
							</th>
						))}
						<th className={`${TH} text-right`}>{getMessage().CLOUD_COL_AMOUNT}</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row, i) => (
						<tr key={i} className="border-b border-stone-100 last:border-0 dark:border-stone-900">
							{row.cells.map((cell, j) => (
								<td key={j} className={TD}>
									{cell}
								</td>
							))}
							<td className={`${TD} text-right tabular-nums`}>{money(row.amount, currency)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

// SHIELD: Cloud keeps its own range. Billing is daily, so the app-wide
// presets (24 hours, 7 days) are too fine to say anything about a bill.
const RANGE_STORAGE_KEY = "shield360.costs.cloud.rangeDays";

function storedRange(): number {
	try {
		const n = Number(window.localStorage.getItem(RANGE_STORAGE_KEY));
		return (CLOUD_RANGES as readonly number[]).includes(n) ? n : DEFAULT_CLOUD_RANGE;
	} catch {
		return DEFAULT_CLOUD_RANGE;
	}
}

export function CloudRangePicker({ value, onChange }: { value: number; onChange: (days: number) => void }) {
	const m = getMessage();
	return (
		<div role="group" aria-label={m.CLOUD_RANGE_LABEL} className="inline-flex overflow-hidden rounded-md border border-stone-200 dark:border-stone-800">
			{CLOUD_RANGES.map((days) => (
				<button
					key={days}
					type="button"
					aria-pressed={value === days}
					onClick={() => onChange(days)}
					className={`px-3 py-1.5 text-xs font-medium transition ${
						value === days
							? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
							: "bg-white text-stone-600 hover:bg-stone-100 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
					}`}
				>
					{m.CLOUD_RANGE_OPTION(days)}
				</button>
			))}
		</div>
	);
}

export default function CloudSpendSection() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<CloudSpend & { trend?: CloudTrend }>();
	const [rangeDays, setRangeDays] = useState(DEFAULT_CLOUD_RANGE);

	useEffect(() => setRangeDays(storedRange()), []);

	const pickRange = (days: number) => {
		setRangeDays(days);
		try {
			window.localStorage.setItem(RANGE_STORAGE_KEY, String(days));
		} catch {
			/* a private window: the choice lasts until the page closes */
		}
	};

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify({ rangeDays }),
			requestType: "POST",
			url: "/api/costs/cloud",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [rangeDays]);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	const picker = (
		<div className="flex items-center justify-end">
			<CloudRangePicker value={rangeDays} onChange={pickRange} />
		</div>
	);

	if (error) return <p className="text-sm text-red-700 dark:text-red-300">{String(error)}</p>;
	if (!data) return <IntermediateState type={isLoading || !isFetched ? "loading" : "nodata"} />;
	const c = data.currency;

	if (!data.connected) {
		return (
			<div className="flex flex-col items-center justify-center gap-2 rounded-md border border-dashed border-stone-300 p-10 text-center dark:border-stone-700">
				<Cloud className="h-8 w-8 text-stone-400" />
				<p className="font-medium text-stone-600 dark:text-stone-300">{m.CLOUD_EMPTY_TITLE}</p>
				<p className="max-w-lg text-sm text-stone-500 dark:text-stone-400">
					{m.CLOUD_EMPTY_BODY}{" "}
					<Link href="/connectors" className="underline">
						{m.CLOUD_EMPTY_LINK}
					</Link>
				</p>
			</div>
		);
	}

	return (
		<div className="flex flex-col gap-4">
			{picker}
			{data.trend ? <CloudTrendSection trend={data.trend} /> : null}
			<h2 className="mt-2 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.CLOUD_BREAKDOWN_HEADING(data.trend?.rangeDays ?? rangeDays)}</h2>
			<div className="grid gap-3 grid-cols-1 sm:grid-cols-3">
				<ValueTile href="#cloud-by-provider" label={m.CLOUD_TILE_TOTAL} value={money(data.total, c)} hint={m.CLOUD_TILE_TOTAL_HELP(data.byProvider.length)} />
				<ValueTile href="#cloud-by-service"
					label={m.CLOUD_TILE_AI}
					value={money(data.ai.amount, c)}
					hint={data.ai.share === null ? m.CLOUD_TILE_AI_HELP_NONE : m.CLOUD_TILE_AI_HELP(`${(data.ai.share * 100).toFixed(1)}%`)}
					tone="text-violet-700 dark:text-violet-300"
				/>
				<ValueTile href="#cloud-by-service" label={m.CLOUD_TILE_OTHER} value={money(data.total - data.ai.amount, c)} hint={m.CLOUD_TILE_OTHER_HELP} />
			</div>

			<div className="grid gap-4 lg:grid-cols-2">
				<Panel id="cloud-by-provider" title={m.CLOUD_BY_PROVIDER}>
					<Rows
						head={[m.CLOUD_COL_PROVIDER, m.CLOUD_COL_AI_PART]}
						rows={data.byProvider.map((p) => ({ cells: [spendTypeLabel(p.source), money(p.aiAmount, c)], amount: p.amount }))}
						currency={c}
					/>
				</Panel>
				<Panel title={m.CLOUD_BY_PROJECT}>
					<Rows head={[m.CLOUD_COL_PROVIDER, m.CLOUD_COL_PROJECT]} rows={data.byProject.map((p) => ({ cells: [p.product, p.project], amount: p.amount }))} currency={c} />
					<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.CLOUD_PROJECT_NOTE}</p>
				</Panel>
			</div>

			<Panel id="cloud-by-service" title={m.CLOUD_BY_SERVICE}>
				<Rows
					head={[m.CLOUD_COL_PROVIDER, m.CLOUD_COL_SERVICE]}
					rows={data.byService.map((s) => ({
						cells: [
							s.product,
							<span key="s" className="inline-flex items-center gap-2">
								{s.service}
								{s.ai ? <Badge className="bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300">{m.CLOUD_AI_BADGE}</Badge> : null}
							</span>,
						],
						amount: s.amount,
					}))}
					currency={c}
				/>
			</Panel>

			<Panel id="cloud-by-day" title={m.CLOUD_BY_DAY}>
				<Rows head={[m.CLOUD_COL_DAY, m.CLOUD_COL_AI_PART]} rows={data.byDay.map((d) => ({ cells: [d.day, money(d.aiAmount, c)], amount: d.amount }))} currency={c} />
			</Panel>

			<p className="text-xs text-stone-500 dark:text-stone-400">{m.CLOUD_FOOTNOTE}</p>
		</div>
	);
}
