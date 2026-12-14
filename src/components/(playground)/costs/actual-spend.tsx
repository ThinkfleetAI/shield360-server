"use client";

/**
 * SHIELD: the top of Costs → Analytics, built from actuals.
 *
 * The biggest number is money someone was billed: subscriptions on file,
 * prorated to the window, plus what API vendors charged for usage. What plan
 * usage would have cost at API prices is kept, but as one quiet, labelled
 * line — never a headline, never green, never the size of real spend.
 */

import Link from "next/link";
import { useMemo, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { spendTypeLabel } from "@/lib/platform/connectors/spend/descriptors";
import { actualSpendByDay, type ActualSpend } from "@/lib/platform/spend/actuals";
import getMessage from "@/constants/messages";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

// Validated with the dataviz palette checker, light and dark.
const COLOR_VARS =
	"[--spend-subs:#059669] [--spend-api:#7c3aed] [--spend-est:#c2410c] [--spend-cloud:#0369a1] dark:[--spend-api:#8b5cf6] dark:[--spend-est:#ea580c] dark:[--spend-cloud:#0ea5e9]";

export type ApiBilled = { total: number; bySource: { source: string; amount: number }[]; daily: { day: string; amount: number }[] };

function money(value: number): string {
	if (value > 0 && value < 0.01) return "<$0.01";
	return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function axisMoney(value: number): string {
	if (value >= 1000) return `$${(value / 1000).toFixed(1)}k`;
	return `$${value.toFixed(value < 10 ? 1 : 0)}`;
}

/** SHIELD: page standard — `href` opens the tab behind the number. */
function Tile({ label, value, hint, children, primary = false, href }: { label: string; value: string; hint?: string; children?: React.ReactNode; primary?: boolean; href?: string }) {
	const className = `rounded-md border p-3 ${
		primary
			? "border-l-4 border-stone-200 border-l-emerald-600 bg-white dark:border-stone-800 dark:border-l-emerald-500 dark:bg-stone-950"
			: "border-stone-200 dark:border-stone-800"
	}${href ? " block transition-shadow hover:shadow-md focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-stone-950 dark:focus-visible:ring-stone-300" : ""}`;
	const inner = (
		<>
			<div className={`font-semibold tabular-nums text-stone-900 dark:text-stone-100 ${primary ? "text-3xl" : "text-2xl"}`}>{value}</div>
			<div className="text-xs font-medium text-stone-600 dark:text-stone-300">{label}</div>
			{children ? <div className="mt-1 text-xs text-stone-500 dark:text-stone-400">{children}</div> : null}
		</>
	);
	return href ? (
		<Link href={href} title={hint} aria-label={getMessage().TILE_OPEN(label)} className={className}>
			{inner}
		</Link>
	) : (
		<div title={hint} className={className}>
			{inner}
		</div>
	);
}

export default function ActualSpendHeadline({
	spend,
	api,
	apiConnected,
	unassignedSeatCost,
	days,
	chargedByDay,
	shadowTile,
	valueChart,
	onPickDay,
}: {
	/** SHIELD: drill-down (F5) — a day's bar narrows the page to that day. */
	onPickDay?: (day: string) => void;
	spend: ActualSpend & { cloudDaily?: { day: string; amount: number }[] };
	api: ApiBilled | null;
	apiConnected: boolean;
	unassignedSeatCost: number;
	/** The window's days, for the daily chart; empty when the window is hourly. */
	days: string[];
	chargedByDay: Map<string, number>;
	shadowTile: React.ReactNode;
	/** The usage-at-API-prices chart, shown only on request. */
	valueChart: React.ReactNode;
}) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const [view, setView] = useState<"actual" | "value">("actual");
	const daily = useMemo(
		() => actualSpendByDay(days, spend, api?.daily ?? [], chargedByDay, spend.cloudDaily ?? []).map((d) => ({ ...d, label: d.day.slice(5) })),
		[days, spend, api, chargedByDay]
	);

	const cloud = spend.cloudAi === null || spend.cloudAi === undefined ? null : money(spend.cloudAi);
	const parts =
		spend.basis === "billed"
			? m.SPEND_REPORT_ACTUAL_PARTS(money(spend.subscriptions), money(spend.apiBilled ?? 0), cloud, spend.estimated > 0 ? money(spend.estimated) : null)
			: spend.basis === "scoped"
				? m.SPEND_REPORT_ACTUAL_PARTS_SCOPED(money(spend.subscriptions), money(spend.estimated))
				: m.SPEND_REPORT_ACTUAL_PARTS_EST(money(spend.subscriptions), money(spend.estimated), cloud);

	return (
		<div className={`flex flex-col gap-3 ${COLOR_VARS}`}>
			<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
				<Tile primary label={m.SPEND_REPORT_ACTUAL_TOTAL} value={money(spend.total)} hint={m.SPEND_REPORT_ACTUAL_TOTAL_HINT}>
					{parts}
					{spend.estimated > 0 ? (
						<span className="ml-1 rounded-sm bg-amber-100 px-1 py-px text-[10px] font-medium uppercase text-amber-800 dark:bg-amber-950 dark:text-amber-300">
							{m.SPEND_REPORT_ESTIMATE_TAG}
						</span>
					) : null}
					{/* SHIELD: the working behind this figure lives on Finance. */}
					{spend.basis !== "scoped" && inWorkspace("/finance") ? (
						<Link href={inWorkspace("/finance")!} className="mt-1 block text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
							{m.FINANCE_HOW}
						</Link>
					) : null}
				</Tile>
				<Tile href={inWorkspace("/costs?tab=subscriptions") ?? undefined} label={m.SPEND_REPORT_SUBSCRIPTIONS} value={money(spend.subscriptions)} hint={m.SPEND_REPORT_SUBSCRIPTIONS_HINT}>
					{m.SPEND_REPORT_SUBSCRIPTIONS_HINT}
					{unassignedSeatCost > 0 ? (
						<span className="text-amber-700 dark:text-amber-400"> · {m.SPEND_REPORT_UNASSIGNED_OF(money(unassignedSeatCost))}</span>
					) : null}
				</Tile>
				{spend.basis === "scoped" ? (
					<Tile label={m.SPEND_REPORT_API_BILLED} value="—">
						{m.SPEND_REPORT_SCOPED_NOTE}
					</Tile>
				) : apiConnected && api ? (
					<Tile href={inWorkspace("/costs?tab=keys") ?? undefined} label={m.SPEND_REPORT_API_BILLED} value={money(api.total)} hint={m.SPEND_REPORT_API_BILLED_HINT}>
						{api.bySource.length
							? api.bySource.map((s) => `${spendTypeLabel(s.source)} ${money(s.amount)}`).join(" · ")
							: m.SPEND_REPORT_API_NONE_IN_WINDOW}
					</Tile>
				) : (
					<Tile label={m.SPEND_REPORT_API_BILLED} value="—">
						{m.SPEND_REPORT_API_NOT_CONNECTED}{" "}
						<Link href="/connectors" className="underline underline-offset-2">
							{m.SPEND_REPORT_CONNECT_BILLING}
						</Link>
					</Tile>
				)}
				{shadowTile}
			</div>

			<div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-stone-500 dark:text-stone-400">
				<span>{view === "actual" ? m.SPEND_REPORT_CHART_ACTUAL : m.SPEND_REPORT_CHART_VALUE}</span>
				<div role="group" aria-label={m.SPEND_REPORT_CHART_VIEW} className="inline-flex overflow-hidden rounded-md border border-stone-200 dark:border-stone-800">
					{(["actual", "value"] as const).map((v) => (
						<button
							key={v}
							type="button"
							aria-pressed={view === v}
							onClick={() => setView(v)}
							className={`px-2.5 py-1 font-medium ${
								view === v
									? "bg-stone-100 text-stone-900 dark:bg-stone-800 dark:text-stone-100"
									: "text-stone-500 hover:bg-stone-50 dark:text-stone-400 dark:hover:bg-stone-900"
							}`}
						>
							{v === "actual" ? m.SPEND_REPORT_VIEW_ACTUAL : m.SPEND_REPORT_VIEW_VALUE}
						</button>
					))}
				</div>
			</div>

			{view === "value" ? (
				valueChart
			) : days.length === 0 ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.SPEND_REPORT_CHART_HOURLY_NOTE}</p>
			) : (
				<div className="h-48 text-stone-500 dark:text-stone-400">
					<ResponsiveContainer width="100%" height="100%">
						<BarChart
							data={daily}
							margin={{ left: 4, right: 12, top: 4 }}
							barCategoryGap={2}
							className={onPickDay ? "cursor-pointer" : undefined}
							onClick={(state) => {
								const day = daily.find((d) => d.label === (state as { activeLabel?: string } | null)?.activeLabel)?.day;
								if (day) onPickDay?.(day);
							}}
						>
							<CartesianGrid vertical={false} stroke="currentColor" strokeOpacity={0.15} />
							<XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={24} tick={{ fill: "currentColor", fontSize: 11 }} />
							<YAxis tickFormatter={axisMoney} width={56} tickLine={false} axisLine={false} tick={{ fill: "currentColor", fontSize: 11 }} />
							<Tooltip formatter={(v) => money(Number(v))} labelClassName="dark:text-stone-700" cursor={{ fill: "currentColor", fillOpacity: 0.08 }} />
							<Legend iconType="square" iconSize={10} wrapperStyle={{ fontSize: 12 }} />
							<Bar dataKey="subscriptions" name={m.SPEND_REPORT_SERIES_SUBSCRIPTIONS} stackId="spend" fill="var(--spend-subs)" isAnimationActive={false} />
							{spend.apiBilled !== null ? (
								<Bar dataKey="api" name={m.SPEND_REPORT_SERIES_API} stackId="spend" fill="var(--spend-api)" isAnimationActive={false} />
							) : null}
							{spend.cloudAi ? (
								<Bar dataKey="cloud" name={m.SPEND_REPORT_SERIES_CLOUD_AI} stackId="spend" fill="var(--spend-cloud)" isAnimationActive={false} />
							) : null}
							{spend.estimated > 0 ? (
								<Bar dataKey="estimated" name={m.SPEND_REPORT_SERIES_ESTIMATED} stackId="spend" fill="var(--spend-est)" isAnimationActive={false} />
							) : null}
						</BarChart>
					</ResponsiveContainer>
				</div>
			)}
		</div>
	);
}
