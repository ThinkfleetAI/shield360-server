"use client";

/**
 * Costs → AI spend.
 *
 * What AI cost over the selected window, and where it went: by person,
 * machine, project, model and tool, with the gaps in the figures said out
 * loud rather than rendered as zero.
 *
 * The headline answers two questions side by side: what AI costs with the
 * subscriptions as they are (seats plus anything charged per token), and what
 * the same usage would cost without them, at list API rates. Every person and
 * machine row carries the same pair.
 *
 * Three kinds of usage value appear and are never summed. Charged is billed by the
 * token. Covered is what seat-covered usage would have cost at list rates —
 * the seat is the payment, so it is not spend. Untracked is usage the tool
 * says is on a plan that no tracked subscription covers, so its real cost is
 * unknown. Seats, prorated to the window, are the other half of the bill.
 */

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
	Area,
	AreaChart,
	Bar,
	BarChart,
	CartesianGrid,
	Legend,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { AlertTriangle, BarChart3, Download, EyeOff, FileCode2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import PersonSessions from "@/components/(playground)/costs/person-sessions";
import { usageToolKey, usageToolLabel } from "@/components/(playground)/costs/tool-label";
// SHIELD: websites and vendors by their names ("Le Chat", "Mistral"), not their ids.
import { assetDisplayName, vendorName } from "@/lib/platform/governance/inventory/display";
import SessionsBehind, { type SessionScope } from "@/components/(playground)/costs/sessions-behind";
import DrilldownPanel, {
	type DrilldownFigure,
	type DrilldownTarget,
} from "@/components/(playground)/collector/drilldown-panel";
import { COLORS } from "../../../../styles/colors";
import { formatCompactNumber } from "@/components/(playground)/manage-dashboard/board-creator/utils/formatters";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
// SHIELD: AI account identity — personal plan tiers, for the Shadow AI filter.
import { isPersonalPlanTier } from "@/lib/platform/ai-accounts/classify";
import type { ShadowItem, ShadowReport } from "@/lib/platform/collector/shadow-ai";
import type {
	ProjectOutput,
	SpendReport as SpendReportData,
	SpendReportBreakdown,
	SpendRow,
} from "@/lib/platform/collector/spend-report";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails, getUpdateFilter } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import { displayKeyHint } from "@/utils/key-hint";
import type { ExportDataset } from "@/lib/platform/collector/spend-export";
import { EntityLinkIcon, EntityLinks } from "@/components/(playground)/collector/entity-link";
import VendorSpendSection from "./vendor-spend";
import ActualSpendHeadline from "./actual-spend";
import { actualSpend, apiBilledCard } from "@/lib/platform/spend/actuals";
import type { AiCostReport } from "@/lib/platform/spend/ai-cost";
import type { VendorSpend } from "@/lib/platform/spend/read";
import { WindowPanButtons, WindowPanSurface } from "./window-pan";
import type { ProjectForecast } from "@/lib/budgets/shared";
import { scrollWithinPage } from "@/utils/scroll-within-page";

export type CostsTab = "analytics" | "models" | "subscriptions" | "configuration";

/** A point on the cost-over-time chart; forecast days carry only the forecast. */
type ChartRow = Partial<Omit<SpendReportData["overTime"][number], "bucket">> & { bucket: string; forecastCharged?: number };

/** Radix Select refuses an empty value, so "no filter" needs a name. */
const ALL = "__all__";

/** Rows shown before the reader asks for more. */
const PAGE = 15;

// The Costs page's green for what is paid, neutral for the comparison, the
// app's primary for per-token charges, amber for what nobody tracks.
const SERIES = {
	withSubscriptions: { color: "#059669" },
	withoutSubscriptions: { color: "#a8a29e" },
	chargedCost: { color: COLORS.primary },
	coveredValue: { color: "#10b981" },
	untrackedValue: { color: "#f59e0b" },
};

function money(value: number): string {
	if (value > 0 && value < 0.01) return "<$0.01";
	return `$${value.toLocaleString(undefined, {
		minimumFractionDigits: 2,
		maximumFractionDigits: 2,
	})}`;
}

function axisMoney(value: number): string {
	if (value >= 1000) return `$${(value / 1000).toFixed(1)}k`;
	return `$${value.toFixed(value < 10 ? 1 : 0)}`;
}

const subscriptionSavingsOf = (row: { coveredValue: number; seatCost: number }) =>
	row.coveredValue - row.seatCost;

/** Savings, signed, with a colour that says which way it went. */
function Savings({ value }: { value: number }) {
	if (Math.abs(value) < 0.005) return <span className="text-stone-400">—</span>;
	return value > 0 ? (
		<span className="text-emerald-600 dark:text-emerald-400">{money(value)}</span>
	) : (
		<span className="text-red-600 dark:text-red-400">−{money(-value)}</span>
	);
}

/** Trims a git remote to something a person recognises. */
function shortRepo(repo: string): string {
	const match = repo.match(/[:/]([^/:]+\/[^/]+?)(?:\.git)?$/);
	return match ? match[1] : repo;
}

function Section({
	title,
	icon,
	actions,
	tone = "default",
	children,
	id,
}: {
	title: string;
	icon?: React.ReactNode;
	actions?: React.ReactNode;
	tone?: "default" | "warning";
	children: React.ReactNode;
	id?: string;
}) {
	const border =
		tone === "warning"
			? "border-amber-300 dark:border-amber-900/70"
			: "border-stone-200 dark:border-stone-800";
	return (
		<section id={id} className={`min-w-0 rounded-lg border bg-white dark:bg-stone-950 ${border}`}>
			<div className={`flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3 ${border}`}>
				<div className="flex items-center gap-2">
					{icon}
					<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
				</div>
				{actions}
			</div>
			<div className="px-4 py-3">{children}</div>
		</section>
	);
}

function Figure({
	value,
	label,
	hint,
	size = "md",
	className = "",
}: {
	value: string;
	label: string;
	hint?: string;
	size?: "lg" | "md";
	className?: string;
}) {
	return (
		<div title={hint}>
			<div
				className={`font-semibold tabular-nums text-stone-900 dark:text-stone-100 ${
					size === "lg" ? "text-3xl" : "text-xl"
				} ${className}`}
			>
				{value}
			</div>
			<div className="text-xs text-stone-500 dark:text-stone-400">{label}</div>
		</div>
	);
}

type SortKey = "withSubscriptions" | "withoutSubscriptions" | "savings" | "tokens" | "responses";

/**
 * One breakdown, sortable and searchable, as a table or a chart.
 *
 * Sortable because the question changes: "who costs most" and "who runs the
 * most requests" have different answers.
 */
function Breakdown({
	title,
	data,
	total,
	noun,
	plural,
	countNote,
	labelFor,
	onPick,
	picked,
	onOpen,
	linkKind,
}: {
	title: string;
	data?: SpendReportBreakdown;
	/** Denominator for the share column: the with-subscriptions total. */
	total: number;
	noun: string;
	/** SHIELD: what the row count counts, in the plural ("people", "computers"). */
	plural: string;
	/** SHIELD: what is in that count, when it is not obvious. */
	countNote?: string;
	labelFor?: (key: string) => string;
	/** Narrow the whole report to this row. */
	onPick?: (key: string) => void;
	picked?: string;
	/** Open this row's detail panel. */
	onOpen?: (key: string) => void;
	/** Rows that are people or computers get a link to their page. */
	linkKind?: "person" | "computer";
}) {
	const m = getMessage();
	const [sort, setSort] = useState<SortKey>("withSubscriptions");
	const [showChart, setShowChart] = useState(false);
	const [query, setQuery] = useState("");
	const [limit, setLimit] = useState(PAGE);

	const rows = useMemo(() => data?.rows ?? [], [data]);
	const label = useCallback(
		(key: string) => (labelFor ? labelFor(key) : key) || m.SPEND_REPORT_UNATTRIBUTED,
		[labelFor, m]
	);

	const sorted = useMemo(() => {
		const q = query.trim().toLowerCase();
		const filtered = q ? rows.filter((row) => label(row.key).toLowerCase().includes(q)) : rows;
		const metric = (row: SpendRow) => (sort === "savings" ? subscriptionSavingsOf(row) : row[sort]);
		return [...filtered].sort((a, b) => metric(b) - metric(a));
	}, [rows, query, sort, label]);

	const pickBar = (key: string | undefined) => {
		if (!key) return;
		if (onPick) onPick(key);
		else onOpen?.(key);
	};
	const chartRows = useMemo(
		() =>
			sorted.slice(0, 10).map((row) => {
				const name = label(row.key);
				return {
					key: row.key,
					name: name.length > 24 ? `${name.slice(0, 23)}…` : name,
					withSubscriptions: row.withSubscriptions,
					withoutSubscriptions: row.withoutSubscriptions,
				};
			}),
		[sorted, label]
	);

	const header = (key: SortKey, text: string, hint?: string) => (
		<th
			title={hint}
			className="cursor-pointer select-none py-2 pr-4 text-right font-medium hover:text-stone-900 dark:hover:text-stone-100"
			onClick={() => setSort(key)}
		>
			{text}
			{sort === key && <span className="ml-1 text-emerald-600 dark:text-emerald-400">▾</span>}
		</th>
	);

	return (
		<Section
			title={title}
			actions={
				<div className="flex items-center gap-2">
					{rows.length > PAGE && (
						<Input
							value={query}
							onChange={(e) => {
								setQuery(e.target.value);
								setLimit(PAGE);
							}}
							placeholder={`${m.SPEND_REPORT_FIND} ${noun}…`}
							className="h-8 w-44 text-xs"
						/>
					)}
					<Button size="sm" variant="outline" className="h-8" onClick={() => setShowChart((v) => !v)}>
						{showChart ? m.SPEND_REPORT_TABLE : m.SPEND_REPORT_CHART}
					</Button>
				</div>
			}
		>
			{rows.length === 0 ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.SPEND_REPORT_NOTHING}</p>
			) : showChart ? (
				<ResponsiveContainer width="100%" height={Math.max(160, chartRows.length * 28 + 40)}>
					<BarChart data={chartRows} layout="vertical" margin={{ left: 8, right: 16 }}>
						<CartesianGrid horizontal={false} strokeDasharray="3 3" opacity={0.3} />
						<XAxis type="number" tickFormatter={axisMoney} className="text-xs" stroke="currentColor" />
						<YAxis
							type="category"
							dataKey="name"
							width={170}
							className="text-xs"
							stroke="currentColor"
							tickLine={false}
							axisLine={false}
						/>
						<Tooltip formatter={(v) => money(Number(v))} labelClassName="dark:text-stone-700" />
						<Legend />
						{/* SHIELD: drill-down — a bar does what its table row does: narrow the report, or open its sessions. */}
						<Bar
							dataKey="withSubscriptions"
							name={m.SPEND_REPORT_WITH_SUBSCRIPTIONS}
							fill={SERIES.withSubscriptions.color}
							onClick={(d: { payload?: { key?: string } }) => pickBar(d?.payload?.key)}
							cursor={onPick || onOpen ? "pointer" : undefined}
						/>
						<Bar
							dataKey="withoutSubscriptions"
							name={m.SPEND_REPORT_WITHOUT_SUBSCRIPTIONS}
							fill={SERIES.withoutSubscriptions.color}
							onClick={(d: { payload?: { key?: string } }) => pickBar(d?.payload?.key)}
							cursor={onPick || onOpen ? "pointer" : undefined}
						/>
					</BarChart>
				</ResponsiveContainer>
			) : (
				// Own scroll container: names run long, and the page must not
				// scroll sideways.
				<div className="overflow-x-auto">
					<table className="w-full min-w-184 text-sm">
						<thead>
							<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<th className="py-2 pr-4 font-medium">{title}</th>
								{header("responses", m.SPEND_REPORT_REQUESTS)}
								{header("tokens", m.SPEND_REPORT_TOKENS)}
								{header("withSubscriptions", m.SPEND_REPORT_WITH_SUBSCRIPTIONS, m.SPEND_REPORT_WITH_HINT)}
								{header("withoutSubscriptions", m.SPEND_REPORT_WITHOUT_SUBSCRIPTIONS, m.SPEND_REPORT_WITHOUT_HINT)}
								{header("savings", m.SPEND_REPORT_SAVINGS, m.SPEND_REPORT_SAVINGS_HINT)}
								<th className="py-2 pr-4 text-right font-medium" title={m.SPEND_REPORT_SHARE_HINT}>
									{m.SPEND_REPORT_SHARE}
								</th>
							</tr>
						</thead>
						<tbody>
							{sorted.slice(0, limit).map((row) => {
								const share = total > 0 ? (row.withSubscriptions / total) * 100 : 0;
								const isPicked = picked !== undefined && picked === row.key;
								return (
									<tr key={row.key} className="border-b border-stone-100 dark:border-stone-900">
										<td className="py-2 pr-4">
											<div className="flex items-center gap-1">
											{(onPick || onOpen) && row.key ? (
												<button
													type="button"
													onClick={() => (onPick ? onPick(row.key) : onOpen!(row.key))}
													title={onPick ? m.SPEND_REPORT_NARROW_HINT : m.SPEND_REPORT_OPEN_SESSIONS_HINT}
													className={`max-w-88 truncate text-left hover:underline ${
														isPicked ? "font-medium text-emerald-700 dark:text-emerald-400" : ""
													}`}
												>
													{label(row.key)}
												</button>
											) : (
												<span className="block max-w-88 truncate" title={row.key}>
													{label(row.key)}
												</span>
											)}
											{linkKind ? <EntityLinkIcon kind={linkKind} name={row.key} /> : null}
											</div>
										</td>
										<td className="py-2 pr-4 text-right tabular-nums">{row.responses.toLocaleString()}</td>
										<td className="py-2 pr-4 text-right tabular-nums">{formatCompactNumber(row.tokens)}</td>
										<td
											className="py-2 pr-4 text-right tabular-nums"
											title={`${m.SPEND_REPORT_SEATS_SHORT} ${money(row.seatCost)} + ${m.SPEND_REPORT_CHARGED_SHORT} ${money(row.chargedCost)}`}
										>
											{row.withSubscriptions > 0 ? money(row.withSubscriptions) : <span className="text-stone-400">—</span>}
										</td>
										<td className="py-2 pr-4 text-right tabular-nums">
											{/*
											  Zero has two meanings that must not look alike: no usage,
											  or usage on a model with no price. Only the second is a
											  gap to go and fix.
											*/}
											{row.tokens > 0 && row.withoutSubscriptions === 0 && (row.unpricedApiResponses ?? row.unpricedResponses) > 0 ? (
												<span className="text-amber-600 dark:text-amber-400">{m.SPEND_REPORT_UNPRICED}</span>
											) : row.withoutSubscriptions > 0 ? (
												<span
													className={row.untrackedValue > 0 || (row.unpricedApiResponses ?? 0) > 0 ? "underline decoration-amber-500 decoration-dotted underline-offset-4" : ""}
													title={
														[
															row.untrackedValue > 0 ? `${money(row.untrackedValue)} ${m.SPEND_REPORT_UNTRACKED_ROW_HINT}` : "",
															(row.unpricedApiResponses ?? 0) > 0 ? m.SPEND_REPORT_UNPRICED_IN_ROW(row.unpricedApiResponses ?? 0) : "",
														]
															.filter(Boolean)
															.join(" · ") || undefined
													}
												>
													{money(row.withoutSubscriptions)}
												</span>
											) : (
												<span className="text-stone-400">—</span>
											)}
										</td>
										<td className="py-2 pr-4 text-right tabular-nums">
											<Savings value={subscriptionSavingsOf(row)} />
											{/* SHIELD: its own line and chip, so "$1.13" and "1.4× seat" never read as one figure. */}
											{row.seatCost > 0 && row.coveredValue > 0 ? (
												<span
													className="mt-0.5 block w-fit ml-auto whitespace-nowrap rounded-sm border border-stone-200 px-1 text-[11px] leading-4 text-stone-500 dark:border-stone-700 dark:text-stone-400"
													title={m.SPEND_REPORT_SEAT_MULTIPLE_HINT(money(row.coveredValue), money(row.seatCost))}
												>
													{m.SPEND_REPORT_SEAT_MULTIPLE(row.coveredValue / row.seatCost)}
												</span>
											) : null}
										</td>
										<td className="py-2 pr-4">
											<div className="flex items-center justify-end gap-2">
												<div className="h-1.5 w-20 overflow-hidden rounded-xs bg-stone-100 dark:bg-stone-800">
													<div className="h-full bg-emerald-500/70" style={{ width: `${Math.min(100, share)}%` }} />
												</div>
												<span className="w-9 text-right text-xs tabular-nums text-stone-500">
													{share.toFixed(0)}%
												</span>
											</div>
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			)}

			{/* What is not on screen, said plainly: the server cap, the page
			    size and a search all hide rows. */}
			{!showChart && rows.length > 0 && (
				<div className="mt-3 flex flex-wrap items-center gap-3 border-t border-stone-100 pt-3 text-xs text-stone-500 dark:border-stone-900 dark:text-stone-400">
					<span className="tabular-nums">
						{/* SHIELD: say what is counted, so person and machine totals reconcile. */}
						{query.trim()
							? m.SPEND_REPORT_SHOWING_MATCHING(Math.min(limit, sorted.length), sorted.length, plural)
							: m.SPEND_REPORT_SHOWING_COUNT(Math.min(limit, sorted.length), data?.distinct ?? rows.length, plural)}
					</span>
					{countNote ? <span>{countNote}</span> : null}
					{limit < sorted.length && (
						<button onClick={() => setLimit((l) => l + 50)} className="underline underline-offset-2 hover:text-stone-900 dark:hover:text-stone-100">
							{m.SPEND_REPORT_SHOW_MORE}
						</button>
					)}
					{limit > PAGE && (
						<button onClick={() => setLimit(PAGE)} className="underline underline-offset-2 hover:text-stone-900 dark:hover:text-stone-100">
							{m.SPEND_REPORT_SHOW_FEWER}
						</button>
					)}
					{(data?.distinct ?? 0) > rows.length && (
						<span className="text-amber-600 dark:text-amber-400">{m.SPEND_REPORT_CAPPED}</span>
					)}
				</div>
			)}
		</Section>
	);
}

function CoveragePanel({
	report,
	onOpenTab,
}: {
	report: SpendReportData;
	onOpenTab?: (tab: CostsTab, query?: Record<string, string>) => void;
}) {
	const m = getMessage();
	const rows = [
		{
			key: "subscription" as const,
			label: m.SPEND_REPORT_COVERAGE_SUBSCRIPTION,
			detail: m.SPEND_REPORT_COVERAGE_SUBSCRIPTION_DETAIL,
			color: "bg-emerald-500",
		},
		{
			key: "metered" as const,
			label: m.SPEND_REPORT_COVERAGE_METERED,
			detail: m.SPEND_REPORT_COVERAGE_METERED_DETAIL,
			color: "bg-orange-500",
		},
		{
			key: "untracked" as const,
			label: m.SPEND_REPORT_COVERAGE_UNTRACKED,
			detail: m.SPEND_REPORT_COVERAGE_UNTRACKED_DETAIL,
			color: "bg-amber-500",
		},
	];
	const totalTokens = Math.max(1, report.totals.tokens);

	return (
		<Section title={m.SPEND_REPORT_COVERAGE_TITLE}>
			<div className="mb-3 flex h-2 w-full overflow-hidden rounded-xs bg-stone-100 dark:bg-stone-800">
				{rows.map((row) => (
					<div
						key={row.key}
						className={row.color}
						style={{ width: `${(report.coverage[row.key].tokens / totalTokens) * 100}%` }}
					/>
				))}
			</div>
			<div className="grid gap-3 md:grid-cols-3">
				{rows.map((row) => {
					const c = report.coverage[row.key];
					return (
						<div key={row.key} className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
							<div className="flex items-center gap-2 text-sm font-medium text-stone-900 dark:text-stone-100">
								<span className={`inline-block h-2.5 w-2.5 rounded-xs ${row.color}`} />
								{row.label}
							</div>
							<div className="mt-2 text-lg font-semibold tabular-nums">{money(c.value)}</div>
							<div className="text-xs tabular-nums text-stone-500 dark:text-stone-400">
								{m.SPEND_REPORT_REQUESTS_COUNT(c.responses)} · {formatCompactNumber(c.tokens)}{" "}
								{m.SPEND_REPORT_TOKENS_LOWER}
							</div>
							<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{row.detail}</p>
							{row.key === "untracked" && c.responses > 0 && onOpenTab && (
								<button
									onClick={() => onOpenTab("subscriptions")}
									className="mt-2 text-xs text-amber-600 underline underline-offset-2 dark:text-amber-400"
								>
									{m.SPEND_REPORT_TRACK_SUBSCRIPTION}
								</button>
							)}
						</div>
					);
				})}
			</div>
		</Section>
	);
}

function DataQualityPanel({ report }: { report: SpendReportData }) {
	const m = getMessage();
	const quality = report.dataQuality;
	if (!quality) return null;
	const scoreTone =
		quality.score >= 90
			? "text-emerald-600 dark:text-emerald-400"
			: quality.score >= 70
				? "text-amber-600 dark:text-amber-400"
				: "text-red-600 dark:text-red-400";
	const pricedShare =
		quality.totalResponses > 0
			? Math.round((quality.pricedResponses / quality.totalResponses) * 100)
			: 100;
	const identityShare =
		quality.totalResponses > 0
			? Math.round((quality.reportedIdentityResponses / quality.totalResponses) * 100)
			: 100;
	const severityClass: Record<string, string> = {
		critical: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300",
		warning: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300",
		info: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900/40 dark:text-stone-300",
	};

	return (
		<Section
			tone={quality.score < 90 || report.recommendations?.length ? "warning" : "default"}
			title={m.SPEND_REPORT_DATA_QUALITY_TITLE}
			icon={<AlertTriangle className={`h-4 w-4 ${quality.score < 90 ? "text-amber-500" : "text-emerald-500"}`} />}
		>
			<p className="mb-3 max-w-prose text-sm text-stone-500 dark:text-stone-400">
				{m.SPEND_REPORT_DATA_QUALITY_DETAIL}
			</p>
			<div className="mb-4 grid gap-3 md:grid-cols-4">
				<Figure value={`${quality.score}/100`} label={m.SPEND_REPORT_DATA_QUALITY_SCORE} className={scoreTone} />
				<Figure value={`${pricedShare}%`} label={m.SPEND_REPORT_DATA_QUALITY_PRICED} />
				<Figure value={`${identityShare}%`} label={m.SPEND_REPORT_DATA_QUALITY_REPORTED_IDENTITY} />
				<Figure value={`${quality.verifiedIdentityResponses.toLocaleString()}`} label={m.SPEND_REPORT_DATA_QUALITY_VERIFIED_IDENTITY} />
			</div>
			<div className="grid gap-4 lg:grid-cols-2">
				<div>
					<div className="mb-2 text-xs font-medium text-stone-500 dark:text-stone-400">
						{m.SPEND_REPORT_DATA_QUALITY_TOP_GAPS}
					</div>
					{quality.gaps.length === 0 ? (
						<p className="text-sm text-emerald-700 dark:text-emerald-400">{m.SPEND_REPORT_DATA_QUALITY_NO_GAPS}</p>
					) : (
						<div className="space-y-2">
							{quality.gaps.slice(0, 4).map((gap) => (
								<div key={gap.key} className="flex items-center justify-between gap-3 rounded-md border border-stone-200 px-3 py-2 text-sm dark:border-stone-800">
									<span className="text-stone-700 dark:text-stone-200">{gap.label}</span>
									<span className="whitespace-nowrap text-xs tabular-nums text-stone-500 dark:text-stone-400">
										{m.SPEND_REPORT_REQUESTS_COUNT(gap.responses)}
									</span>
								</div>
							))}
						</div>
					)}
				</div>
				<div>
					<div className="mb-2 text-xs font-medium text-stone-500 dark:text-stone-400">
						{m.SPEND_REPORT_DATA_QUALITY_RECOMMENDATIONS}
					</div>
					{!report.recommendations?.length ? (
						<p className="text-sm text-emerald-700 dark:text-emerald-400">
							{m.SPEND_REPORT_DATA_QUALITY_NO_RECOMMENDATIONS}
						</p>
					) : (
						<div className="space-y-2">
							{report.recommendations.slice(0, 4).map((rec) => (
								<div key={rec.id} className={`rounded-md border px-3 py-2 text-sm ${severityClass[rec.severity] || severityClass.info}`}>
									<div className="font-medium">{rec.title}</div>
									<div className="mt-1 text-xs opacity-80">
										{rec.detail}
										{rec.impact ? ` ${money(rec.impact)}.` : ""}
									</div>
								</div>
							))}
						</div>
					)}
				</div>
			</div>
		</Section>
	);
}

function duration(seconds: number): string {
	if (seconds < 60) return `${Math.round(seconds)}s`;
	const mins = Math.round(seconds / 60);
	if (mins < 60) return `${mins}m`;
	const hours = seconds / 3600;
	return hours < 10 ? `${hours.toFixed(1)}h` : `${Math.round(hours).toLocaleString()}h`;
}

const STATUS_STYLE: Record<ShadowItem["status"], string> = {
	shadow: "border-red-300 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300",
	review: "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300",
	sanctioned:
		"border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300",
};

/**
 * AI in use that nobody is tracking or paying for centrally.
 *
 * Flagged items first: shadow (no seat from that vendor) and review (billed
 * per token, on a key that may not be the company's). Sanctioned use is kept
 * behind a toggle — it is the context that makes the flagged list credible,
 * not the point of the section.
 */
function ShadowAI({
	report,
	onOpenTab,
	onOpen,
}: {
	report: ShadowReport;
	onOpenTab?: (tab: CostsTab, query?: Record<string, string>) => void;
	onOpen?: (target: DrilldownTarget) => void;
}) {
	const m = getMessage();
	const [showSanctioned, setShowSanctioned] = useState(false);
	// SHIELD: AI account identity — narrow to tools reporting a personal plan tier.
	const [personalOnly, setPersonalOnly] = useState(false);
	const flagged = report.items.filter((item) => item.status !== "sanctioned");
	const sanctioned = report.items.filter((item) => item.status === "sanctioned");
	const all = showSanctioned ? [...flagged, ...sanctioned] : flagged;
	const shown = personalOnly ? all.filter((item) => item.kind === "plan" && isPersonalPlanTier(item.plan || "")) : all;
	const hasPersonal = report.items.some((item) => item.kind === "plan" && isPersonalPlanTier(item.plan || ""));

	const kindLabel: Record<ShadowItem["kind"], string> = {
		plan: m.SPEND_REPORT_SHADOW_KIND_PLAN,
		"api-key": m.SPEND_REPORT_SHADOW_KIND_API_KEY,
		web: m.SPEND_REPORT_SHADOW_KIND_WEB,
		app: m.SPEND_REPORT_SHADOW_KIND_APP,
		network: m.SPEND_REPORT_SHADOW_KIND_NETWORK,
	};
	const statusLabel: Record<ShadowItem["status"], string> = {
		shadow: m.SPEND_REPORT_SHADOW_STATUS_SHADOW,
		review: m.SPEND_REPORT_SHADOW_STATUS_REVIEW,
		sanctioned: m.SPEND_REPORT_SHADOW_STATUS_SANCTIONED,
	};

	const usage = (item: ShadowItem) => {
		if (item.responses > 0) {
			return `${m.SPEND_REPORT_REQUESTS_COUNT(item.responses)} · ${formatCompactNumber(item.tokens)} ${m.SPEND_REPORT_TOKENS_LOWER}`;
		}
		if (item.seconds > 0) return `${duration(item.seconds)} ${m.SPEND_REPORT_SHADOW_IN_USE}`;
		if (item.samples > 0) return `${item.samples.toLocaleString()} ${m.SPEND_REPORT_SHADOW_CONNECTIONS}`;
		return "—";
	};

	return (
		<Section
			id="shadow-ai"
			tone={flagged.length > 0 ? "warning" : "default"}
			title={m.SPEND_REPORT_SHADOW_TITLE}
			icon={<EyeOff className={`h-4 w-4 ${flagged.length > 0 ? "text-red-500" : "text-stone-400"}`} />}
			actions={
				sanctioned.length > 0 || hasPersonal ? (
					<div className="flex items-center gap-2">
						{hasPersonal && (
							<Button size="sm" variant={personalOnly ? "default" : "outline"} className="h-8 text-xs" onClick={() => setPersonalOnly((v) => !v)}>
								{m.SHADOW_AI_PERSONAL_ONLY}
							</Button>
						)}
						{sanctioned.length > 0 && (
							<Button size="sm" variant="outline" className="h-8 text-xs" onClick={() => setShowSanctioned((v) => !v)}>
								{showSanctioned
									? m.SPEND_REPORT_SHADOW_HIDE_SANCTIONED
									: `${m.SPEND_REPORT_SHADOW_SHOW_SANCTIONED} (${sanctioned.length})`}
							</Button>
						)}
					</div>
				) : undefined
			}
		>
			<p className="mb-3 max-w-prose text-sm text-stone-500 dark:text-stone-400">{m.SPEND_REPORT_SHADOW_DETAIL}</p>

			<div className="mb-4 flex flex-wrap gap-x-10 gap-y-3">
				<Figure
					value={report.summary.tools.toLocaleString()}
					label={m.SPEND_REPORT_SHADOW_TOOLS}
					className={report.summary.tools > 0 ? "text-red-600! dark:text-red-400!" : ""}
				/>
				<Figure value={report.summary.people.toLocaleString()} label={m.SPEND_REPORT_SHADOW_PEOPLE} />
				<Figure value={report.summary.machines.toLocaleString()} label={m.SPEND_REPORT_SHADOW_MACHINES} />
				<Figure
					value={money(report.summary.value)}
					label={m.SPEND_REPORT_SHADOW_VALUE}
					hint={m.SPEND_REPORT_SHADOW_VALUE_HINT}
				/>
				{report.summary.reviewValue > 0 && (
					<Figure value={money(report.summary.reviewValue)} label={m.SPEND_REPORT_SHADOW_REVIEW_VALUE} />
				)}
				{report.summary.keys > 0 && (
					<Figure
						value={report.summary.keys.toLocaleString()}
						label={m.SPEND_REPORT_SHADOW_KEYS}
						className="text-amber-600! dark:text-amber-400!"
					/>
				)}
			</div>

			{shown.length === 0 ? (
				<p className="text-sm text-emerald-700 dark:text-emerald-400">{m.SPEND_REPORT_SHADOW_NONE}</p>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full min-w-4xl text-sm">
						<thead>
							<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_SHADOW_COL_STATUS}</th>
								<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_SHADOW_COL_WHAT}</th>
								<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_SHADOW_COL_WHO}</th>
								<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_SHADOW_COL_MACHINES}</th>
								<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_SHADOW_COL_USAGE}</th>
								<th className="py-2 pr-4 text-right font-medium" title={m.SPEND_REPORT_SHADOW_VALUE_HINT}>
									{m.SPEND_REPORT_WITHOUT_SUBSCRIPTIONS}
								</th>
								<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_SEEN}</th>
								<th className="py-2 pr-4 font-medium" />
							</tr>
						</thead>
						<tbody>
							{shown.map((item) => (
								<tr
									key={`${item.kind}|${item.name}|${item.vendor}|${item.plan ?? ""}`}
									className={`border-b border-stone-100 align-top dark:border-stone-900 ${
										item.status === "sanctioned" ? "opacity-70" : ""
									}`}
								>
									<td className="py-2 pr-4">
										<span className={`inline-block rounded-sm border px-1.5 py-0.5 text-[11px] font-medium ${STATUS_STYLE[item.status]}`}>
											{statusLabel[item.status]}
										</span>
									</td>
									<td className="py-2 pr-4">
										<div className="font-medium text-stone-900 dark:text-stone-100">
											{onOpen && (item.kind === "web" || item.kind === "app") ? (
												<button
													type="button"
													className="text-left hover:underline"
													title={m.SPEND_REPORT_OPEN_HINT}
													onClick={() =>
														onOpen({
															kind: item.kind === "web" ? "service" : "app",
															value: item.name,
															title: item.name,
														})
													}
												>
													{assetDisplayName({ type: "tool", name: item.name })}
												</button>
											) : item.kind === "plan" || item.kind === "api-key" ? (
												// SHIELD: the product and plan, not the collector's raw key (kept as the tooltip).
												<span title={usageToolKey(item.name, item.plan)}>{usageToolLabel(item.name, item.plan)}</span>
											) : (
												assetDisplayName({ type: "tool", name: item.name })
											)}
										</div>
										<div className="text-xs text-stone-500 dark:text-stone-400">
											{item.kind === "plan" && item.subscription
												? m.SPEND_REPORT_SHADOW_KIND_PLAN_NO_SEAT(item.subscription)
												: kindLabel[item.kind]}{" "}
											· {vendorName(item.vendor)}
										</div>
										{item.keys.length > 0 && (
											<div
												className="mt-1 font-mono text-[11px] text-amber-600 dark:text-amber-400"
												title={m.SPEND_REPORT_SHADOW_KEYS_HINT}
											>
												{m.SPEND_REPORT_SHADOW_KEY}: {item.keys.slice(0, 2).map(displayKeyHint).join(", ")}
												{item.keys.length > 2 ? ` +${item.keys.length - 2}` : ""}
											</div>
										)}
									</td>
									<td className="py-2 pr-4">
										{item.people.length > 0 && (
											<div>
												<EntityLinks kind="person" names={item.people} />
											</div>
										)}
										{item.coveredPeople.length > 0 && (
											<div className="text-xs text-emerald-700 dark:text-emerald-400" title={m.SPEND_REPORT_SHADOW_COVERED_HINT}>
												<EntityLinks kind="person" names={item.coveredPeople} /> {m.SPEND_REPORT_SHADOW_HAS_SEAT}
											</div>
										)}
									</td>
									<td className="py-2 pr-4 text-stone-500 dark:text-stone-400">
										<EntityLinks kind="computer" names={item.machines} max={2} />
									</td>
									<td className="py-2 pr-4 tabular-nums text-stone-600 dark:text-stone-300">{usage(item)}</td>
									<td className="py-2 pr-4 text-right tabular-nums">
										{item.value > 0 ? money(item.value) : <span className="text-stone-400">—</span>}
									</td>
									<td className="whitespace-nowrap py-2 pr-4 text-xs text-stone-500">{formatDateTime(item.lastSeen, undefined, item.lastSeen.slice(0, 16))}</td>
									<td className="py-2 pr-4">
										{item.status === "shadow" && onOpenTab && (
											<button
												onClick={() => onOpenTab("subscriptions", item.vendor ? { vendor: item.vendor } : undefined)}
												className="whitespace-nowrap text-xs text-emerald-700 underline underline-offset-2 dark:text-emerald-400"
												title={item.subscription ? m.SPEND_REPORT_SHADOW_ASSIGN_SEAT_HINT : m.SPEND_REPORT_SHADOW_SANCTION_HINT}
											>
												{item.subscription ? m.SPEND_REPORT_SHADOW_ASSIGN_SEAT : m.SPEND_REPORT_SHADOW_SANCTION}
											</button>
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</Section>
	);
}

function Outcomes({ projects, onOpen }: { projects: ProjectOutput[]; onOpen?: (repository: string) => void }) {
	const m = getMessage();
	return (
		<Section title={m.SPEND_REPORT_OUTPUT_TITLE} icon={<FileCode2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}>
			<p className="mb-3 max-w-prose text-sm text-stone-500 dark:text-stone-400">{m.SPEND_REPORT_OUTPUT_DETAIL}</p>
			{projects.length === 0 ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.SPEND_REPORT_OUTPUT_NONE}</p>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full min-w-xl text-sm">
						<thead>
							<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_PROJECT}</th>
								<th className="py-2 pr-4 text-right font-medium">{m.SPEND_REPORT_WITH_SUBSCRIPTIONS}</th>
								<th className="py-2 pr-4 text-right font-medium">{m.SPEND_REPORT_WITHOUT_SUBSCRIPTIONS}</th>
								<th className="py-2 pr-4 text-right font-medium">{m.SPEND_REPORT_LINES}</th>
								<th className="py-2 pr-4 text-right font-medium">{m.SPEND_REPORT_SESSIONS}</th>
							</tr>
						</thead>
						<tbody>
							{projects.map((p) => (
								<tr key={p.repository} className="border-b border-stone-100 dark:border-stone-900">
									<td className="py-2 pr-4">
										{onOpen ? (
											<button
												type="button"
												onClick={() => onOpen(p.repository)}
												title={m.SPEND_REPORT_OPEN_SESSIONS_HINT}
												className="block max-w-104 truncate text-left hover:underline"
											>
												{shortRepo(p.repository)}
											</button>
										) : (
											<span className="block max-w-104 truncate" title={p.repository}>
												{shortRepo(p.repository)}
											</span>
										)}
									</td>
									<td className="py-2 pr-4 text-right tabular-nums">
										{p.withSubscriptions > 0 ? money(p.withSubscriptions) : <span className="text-stone-400">—</span>}
									</td>
									<td className="py-2 pr-4 text-right tabular-nums">
										{p.withoutSubscriptions > 0 ? money(p.withoutSubscriptions) : <span className="text-stone-400">—</span>}
									</td>
									<td className="py-2 pr-4 text-right tabular-nums">
										{p.linesAdded > 0 ? (
											<>
												+{p.linesAdded.toLocaleString()}
												{p.linesRemoved > 0 && (
													<span className="ml-1 text-stone-500">−{p.linesRemoved.toLocaleString()}</span>
												)}
											</>
										) : (
											<span className="text-stone-400" title={m.SPEND_REPORT_NOT_REPORTED_HINT}>
												{m.SPEND_REPORT_NOT_REPORTED}
											</span>
										)}
									</td>
									<td className="py-2 pr-4 text-right tabular-nums text-stone-500">
										{p.sessions > 0 ? p.sessions.toLocaleString() : "—"}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</Section>
	);
}

export default function SpendReport({ onOpenTab, onSpend }: { onOpenTab?: (tab: CostsTab) => void; onSpend?: (hasSpend: boolean) => void }) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	// SHIELD: `aiCost` is the project's total AI cost, as Home and Executive show it.
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<SpendReportData & { aiCost?: AiCostReport | null }>();
	// SHIELD: what API vendors billed over the same window, for the actual-spend headline.
	const vendorBills = useFetchWrapper<VendorSpend>();

	// Who and which machine the whole report is narrowed to. Applied in SQL,
	// because the breakdowns are capped and a browser-side filter would miss
	// the person ranked hundred-and-first.
	// A link from someone's Visibility page opens the report already on them.
	const linkedPerson = useSearchParams().get("user") || "";
	const [person, setPerson] = useState(linkedPerson);
	const linkedMachine = useSearchParams().get("host") || "";
	const [machine, setMachine] = useState(linkedMachine);
	// SHIELD: workspace detail drawers — a person's or computer's name on this page links here
	// (/costs?user=, lib/workspaces/routes.ts WORKSPACE_QUERY_MIRRORS): follow the new value.
	useEffect(() => {
		if (linkedPerson) setPerson(linkedPerson);
	}, [linkedPerson]);
	useEffect(() => {
		if (linkedMachine) setMachine(linkedMachine);
	}, [linkedMachine]);
	const [opened, setOpened] = useState<DrilldownTarget | null>(null);
	// SHIELD: drill-down (F8) — ?model= opens that model's detail (Finance home's top drivers link here).
	const linkedModel = useSearchParams().get("model") || "";
	useEffect(() => {
		if (linkedModel) setOpened({ kind: "model", value: linkedModel, title: getMessage().SPEND_REPORT_KIND_MODEL });
	}, [linkedModel]);
	// SHIELD: drill-down (F13) — ?repo= opens that repository's sessions and spend (Executive links here).
	const linkedRepo = useSearchParams().get("repo") || "";
	useEffect(() => {
		if (linkedRepo) setOpened({ kind: "repository", value: linkedRepo, title: getMessage().SPEND_REPORT_KIND_REPOSITORY });
	}, [linkedRepo]);
	// SHIELD: drill-down (F4) — a department narrows the people breakdown to its members; ?team= picks one.
	const linkedTeam = useSearchParams().get("team") || "";
	const [department, setDepartment] = useState(linkedTeam);
	useEffect(() => {
		if (linkedTeam) setDepartment(linkedTeam);
	}, [linkedTeam]);
	// SHIELD: drill-down (F5) — a day (or hour) in a spend chart narrows the page's window to it.
	const updateFilter = useRootStore(getUpdateFilter);
	const narrowToBucket = (bucket: string, hourly: boolean) => {
		const start = new Date(hourly ? (bucket.includes("T") ? bucket : `${bucket.replace(" ", "T")}Z`) : `${bucket.slice(0, 10)}T00:00:00.000Z`);
		if (!Number.isFinite(start.getTime())) return;
		const end = new Date(start.getTime() + (hourly ? 3_600_000 : 86_400_000) - 1);
		updateFilter("timeLimit.type", "CUSTOM", { start, end });
	};

	// SHIELD: a row opens with its money already known, from the report on
	// screen, and with the sessions behind it in the same scope as the page.
	const openedFigures = useMemo<DrilldownFigure[]>(() => {
		if (!opened || !data) return [];
		if (opened.kind === "repository") {
			const row = data.output.find((p) => p.repository === opened.value);
			if (!row) return [];
			return [
				{ label: m.SPEND_REPORT_DRILLDOWN_WITH, value: money(row.withSubscriptions), hint: m.SPEND_REPORT_WITH_HINT },
				{ label: m.SPEND_REPORT_DRILLDOWN_WITHOUT, value: money(row.withoutSubscriptions), hint: m.SPEND_REPORT_WITHOUT_HINT },
				{
					label: m.SPEND_REPORT_DRILLDOWN_LINES,
					value: row.linesAdded > 0 ? `+${row.linesAdded.toLocaleString()}` : m.SPEND_REPORT_NOT_REPORTED,
				},
				{ label: m.SPEND_REPORT_DRILLDOWN_SESSIONS, value: row.sessions.toLocaleString() },
			];
		}
		const breakdown =
			opened.kind === "project" ? data.byProject : opened.kind === "model" ? data.byModel : opened.kind === "tool" ? data.byTool : null;
		const row = breakdown?.rows.find((r) => r.key === opened.value);
		if (!row) return [];
		return [
			{ label: m.SPEND_REPORT_DRILLDOWN_WITH, value: money(row.withSubscriptions), hint: m.SPEND_REPORT_WITH_HINT },
			{ label: m.SPEND_REPORT_DRILLDOWN_WITHOUT, value: money(row.withoutSubscriptions), hint: m.SPEND_REPORT_WITHOUT_HINT },
			{ label: m.SPEND_REPORT_DRILLDOWN_REQUESTS, value: row.responses.toLocaleString() },
			{ label: m.SPEND_REPORT_DRILLDOWN_TOKENS, value: formatCompactNumber(row.tokens) },
		];
	}, [opened, data, m]);

	const openedScope = useMemo<SessionScope | null>(() => {
		if (!opened) return null;
		const user = person || undefined;
		switch (opened.kind) {
			case "project":
				return { project: opened.value, user };
			case "repository":
				return { repo: opened.value, user };
			case "model":
				return { model: opened.value, user };
			case "tool":
				return { vendor: opened.value, user };
			default:
				return null;
		}
	}, [opened, person]);

	// Narrowing to a person or machine is how their detail opens: the whole
	// report re-runs for them, so jump back to the top where it starts.
	const narrow = (set: (value: string) => void, current: string) => (key: string) => {
		set(key === current ? "" : key);
		scrollWithinPage(document.getElementById("spend-report-top"), { behavior: "smooth", block: "start" });
	};

	const load = useCallback(() => {
		fireRequest({
			body: JSON.stringify({
				...getFilterParamsForDashboard(filter),
				userName: person || undefined,
				hostName: machine || undefined,
			}),
			requestType: "POST",
			url: "/api/visibility/spend-report",
			responseDataKey: "data[0]",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, person, machine]);

	useEffect(() => {
		if (filter.timeLimit.start && filter.timeLimit.end && pingStatus === "success") load();
	}, [filter, load, pingStatus]);

	// Same window and scope as the screen, so the file agrees with what is
	// on it. Fetched rather than linked: the route needs the POST body and the
	// project headers every other request carries.
	const [exporting, setExporting] = useState(false);
	const exportCsv = async (dataset: ExportDataset) => {
		setExporting(true);
		try {
			const response = await fetch("/api/visibility/spend-report/export", {
				method: "POST",
				headers: getRequestHeaders({ "Content-Type": "application/json" }),
				body: JSON.stringify({
					...getFilterParamsForDashboard(filter),
					userName: person || undefined,
					hostName: machine || undefined,
					dataset,
				}),
			});
			if (!response.ok) throw new Error(String(response.status));
			const blob = await response.blob();
			const disposition = response.headers.get("Content-Disposition") || "";
			const filename = /filename="([^"]+)"/.exec(disposition)?.[1] || `shield360-ai-spend_${dataset}.csv`;
			const url = URL.createObjectURL(blob);
			const anchor = document.createElement("a");
			anchor.href = url;
			anchor.download = filename;
			anchor.click();
			URL.revokeObjectURL(url);
		} catch {
			toast.error(m.SPEND_REPORT_EXPORT_FAILED, { id: "spend-export" });
		} finally {
			setExporting(false);
		}
	};
	const exportOptions: { dataset: ExportDataset; label: string }[] = [
		{ dataset: "usage", label: m.SPEND_REPORT_EXPORT_USAGE },
		{ dataset: "summary", label: m.SPEND_REPORT_EXPORT_SUMMARY },
		{ dataset: "people", label: m.SPEND_REPORT_BY_PERSON },
		{ dataset: "machines", label: m.SPEND_REPORT_BY_MACHINE },
		{ dataset: "projects", label: m.SPEND_REPORT_BY_PROJECT },
		{ dataset: "models", label: m.SPEND_REPORT_BY_MODEL },
		{ dataset: "tools", label: m.SPEND_REPORT_BY_TOOL },
		{ dataset: "shadow", label: m.SPEND_REPORT_SHADOW_TITLE },
		{ dataset: "output", label: m.SPEND_REPORT_OUTPUT_TITLE },
		{ dataset: "websites", label: m.SPEND_REPORT_EXPORT_WEBSITES },
		{ dataset: "network", label: m.SPEND_REPORT_EXPORT_NETWORK },
	];

	const report = data && data.totals ? data : null;

	// The fetch hook keeps the last good response on screen while a new one
	// loads, and after one fails. Without this check a range change that is
	// still loading — or that failed — shows the previous window's numbers
	// under the new window's picker, which is exactly the wrong answer.
	const requested = useMemo(() => {
		const start = new Date(filter.timeLimit.start as unknown as string).getTime();
		const end = new Date(filter.timeLimit.end as unknown as string).getTime();
		return { start, end };
	}, [filter.timeLimit.start, filter.timeLimit.end]);
	const stale = Boolean(
		report &&
			(Math.abs(Date.parse(report.window.start) - requested.start) > 1000 ||
				Math.abs(Date.parse(report.window.end) - requested.end) > 1000 ||
				(report.scope.userName || "") !== person ||
				(report.scope.hostName || "") !== machine)
	);
	const totals = report?.totals;
	const hasUntracked = (totals?.untrackedValue ?? 0) > 0;
	// SHIELD: whether this report covers any spend, for the page to decide what
	// the older application-only charts below it would add.
	const hasSpend = Boolean(totals && !stale && (totals.withSubscriptions > 0 || totals.responses > 0));
	useEffect(() => {
		onSpend?.(hasSpend);
	}, [hasSpend, onSpend]);
	// SHIELD: as the reader writes dates, not ISO days.
	const windowLabel = report
		? `${formatDateTime(report.window.start, { dateStyle: "medium" }, report.window.start.slice(0, 10))} → ${formatDateTime(report.window.end, { dateStyle: "medium" }, report.window.end.slice(0, 10))}`
		: "";
	// SHIELD: where charged usage is heading for the rest of the month, drawn
	// dashed after the last day of actuals. Only for the whole project, by the
	// day, on a window that ends now; a caller without budgets simply gets no line.
	const [projectForecast, setProjectForecast] = useState<ProjectForecast | null>(null);
	const forecastEnd = report?.window.end;
	const forecastable = report?.granularity === "day" && !person && !machine;
	useEffect(() => {
		setProjectForecast(null);
		if (!forecastEnd || !forecastable || Math.abs(Date.now() - Date.parse(forecastEnd)) > 36 * 3600_000) return;
		if (typeof fetch !== "function") return;
		let cancelled = false;
		fetch("/api/budgets/forecast", { cache: "no-store", headers: getRequestHeaders() })
			.then((response) => (response.ok ? response.json() : null))
			.then((body: { data?: ProjectForecast } | null) => {
				if (!cancelled && body?.data?.forecast) setProjectForecast(body.data);
			})
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [forecastEnd, forecastable]);

	const chartData = useMemo(() => {
		const rows: ChartRow[] = (report?.overTime ?? []).map((row) => ({
			...row,
			bucket: row.bucket.slice(5),
		}));
		const days = forecastable ? (projectForecast?.forecast.charged.daily ?? []) : [];
		const seen = new Set((report?.overTime ?? []).map((row) => row.bucket.slice(0, 10)));
		const ahead = days.filter((d) => !seen.has(d.day) && d.day > (report?.overTime.at(-1)?.bucket.slice(0, 10) ?? ""));
		if (!rows.length || !ahead.length) return rows;
		// Start the dashed line where the actuals end, so the two join.
		rows[rows.length - 1] = { ...rows[rows.length - 1], forecastCharged: rows[rows.length - 1].chargedCost };
		return [...rows, ...ahead.map((d) => ({ bucket: d.day.slice(5), forecastCharged: d.amount }))];
	}, [report, projectForecast, forecastable]);
	const hasForecast = chartData.some((row) => row.forecastCharged !== undefined);

	const reportStart = report?.window.start;
	const reportEnd = report?.window.end;
	useEffect(() => {
		if (!reportStart || !reportEnd) return;
		vendorBills.fireRequest({
			requestType: "POST",
			url: "/api/visibility/vendor-spend",
			body: JSON.stringify({ timeLimit: { start: reportStart, end: reportEnd } }),
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [reportStart, reportEnd]);

	const scopeControls = (
		<div className="flex flex-wrap items-center gap-2">
			{stale && !error && (
				<span className="flex items-center gap-1.5 text-xs text-stone-500">
					<span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
					{m.SPEND_REPORT_UPDATING}
				</span>
			)}
			<Select value={person || ALL} onValueChange={(v) => setPerson(v === ALL ? "" : v)}>
				<SelectTrigger className="h-8 w-[180px] text-xs">
					<SelectValue placeholder={m.SPEND_REPORT_EVERYONE} />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={ALL}>{m.SPEND_REPORT_EVERYONE}</SelectItem>
					{(report?.options.people ?? []).map((name) => (
						<SelectItem key={name} value={name}>
							{name}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<Select value={machine || ALL} onValueChange={(v) => setMachine(v === ALL ? "" : v)}>
				<SelectTrigger className="h-8 w-[200px] text-xs">
					<SelectValue placeholder={m.SPEND_REPORT_ALL_MACHINES} />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value={ALL}>{m.SPEND_REPORT_ALL_MACHINES}</SelectItem>
					{(report?.options.machines ?? []).map((name) => (
						<SelectItem key={name} value={name}>
							{name}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" disabled={exporting || !report}>
						<Download className="h-3.5 w-3.5" />
						{exporting ? m.SPEND_REPORT_EXPORTING : m.SPEND_REPORT_EXPORT}
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-60">
					<DropdownMenuLabel className="text-xs font-normal text-stone-500">
						{m.SPEND_REPORT_EXPORT_HINT}
					</DropdownMenuLabel>
					<DropdownMenuSeparator />
					{exportOptions.map((option, index) => (
						<div key={option.dataset}>
							{index === 2 || index === 9 ? <DropdownMenuSeparator /> : null}
							<DropdownMenuItem className="text-xs" onSelect={() => exportCsv(option.dataset)}>
								{option.label}
							</DropdownMenuItem>
						</div>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
			{(person || machine) && (
				<Button
					size="sm"
					variant="ghost"
					className="h-8 text-xs"
					onClick={() => {
						setPerson("");
						setMachine("");
					}}
				>
					{m.SPEND_REPORT_CLEAR}
				</Button>
			)}
		</div>
	);

	let headline: React.ReactNode;
	if (error && (!report || stale)) {
		// A failed request must never render as $0.00 — that reads as "you
		// spent nothing", confidently and wrongly.
		headline = (
			<div className="flex items-start gap-2 rounded-sm border border-red-300 bg-red-50 px-3 py-3 dark:border-red-900/60 dark:bg-red-950/30">
				<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
				<div className="text-sm">
					<div className="font-medium text-red-700 dark:text-red-400">{m.SPEND_REPORT_FAILED}</div>
					<p className="mt-1 max-w-prose text-stone-500">{m.SPEND_REPORT_FAILED_DETAIL}</p>
					<Button size="sm" variant="outline" className="mt-2" onClick={load}>
						{m.SPEND_REPORT_RETRY}
					</Button>
				</div>
			</div>
		);
	} else if (!report && (isLoading || !isFetched || pingStatus === "pending")) {
		headline = <IntermediateState type="loading" classNames="h-24" />;
	} else if (!report || !totals) {
		headline = <p className="text-sm text-stone-500 dark:text-stone-400">{m.SPEND_REPORT_NO_COLLECTOR}</p>;
	} else {
		const scoped = Boolean(person || machine);
		const vendorData = vendorBills.data;
		const apiConnected = !scoped && Boolean(vendorData?.api?.connected);
		// SHIELD: unscoped, the server's total (seats + API + cloud AI) is the
		// headline, so it matches Home and Executive to the cent.
		const spend =
			!scoped && report.aiCost
				? report.aiCost
				: actualSpend({
						seatCost: totals.seatCost,
						chargedCost: totals.chargedCost,
						apiBilled: apiConnected ? vendorData!.api.total : null,
						scoped,
					});
		// The window's days for the daily chart; an hourly window has none.
		const windowDays: string[] = [];
		if (report.granularity === "day") {
			for (let d = new Date(`${report.window.start.slice(0, 10)}T00:00:00Z`); d.toISOString().slice(0, 10) <= report.window.end.slice(0, 10); d = new Date(d.getTime() + 86_400_000)) {
				windowDays.push(d.toISOString().slice(0, 10));
			}
		}
		const chargedByDay = new Map(report.overTime.map((row) => [row.bucket.slice(0, 10), row.chargedCost]));
		const planValue = totals.coveredValue + totals.untrackedValue;
		headline = (
			<>
				<ActualSpendHeadline
					onPickDay={(day) => narrowToBucket(day, false)}
					spend={spend}
					// SHIELD: the card reads the headline's ledger so the two agree.
					api={apiConnected ? apiBilledCard(vendorData!.api, spend === report.aiCost ? report.aiCost : null) : null}
					apiConnected={apiConnected}
					unassignedSeatCost={totals.unassignedSeatCost}
					days={windowDays}
					chargedByDay={chargedByDay}
					shadowTile={
									<a
										href="#shadow-ai"
										className={`block rounded-md border p-3 transition hover:shadow-xs ${
											report.shadow.summary.tools > 0
												? "border-red-200 bg-red-50/60 dark:border-red-900/60 dark:bg-red-950/30"
												: "border-stone-200 dark:border-stone-800"
										}`}
									>
										<Figure
											size="lg"
											value={report.shadow.summary.tools.toLocaleString()}
											label={m.SPEND_REPORT_SHADOW_CARD}
											className={report.shadow.summary.tools > 0 ? "text-red-600! dark:text-red-400!" : ""}
										/>
										<div className="mt-1 text-xs text-stone-500 dark:text-stone-400">
											{report.shadow.summary.people} {m.SPEND_REPORT_SHADOW_CARD_PEOPLE} ·{" "}
											{money(report.shadow.summary.value)} {m.SPEND_REPORT_SHADOW_CARD_VALUE}
										</div>
									</a>
					}
					valueChart={
						<>
						{chartData.length > 1 && (
							<div className="mt-5">
								<div className="mb-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 dark:text-stone-400">
									<span>{report.granularity === "hour" ? m.SPEND_REPORT_HOURLY : m.SPEND_REPORT_DAILY}</span>
									{totals.chargedCost === 0 && totals.coveredValue + totals.untrackedValue > 0 && (
										<span>{m.SPEND_REPORT_NOTHING_CHARGED}</span>
									)}
									{hasForecast && <span>{m.SPEND_REPORT_FORECAST_HINT}</span>}
									{/* The window is the page's: sliding it here slides
									    every figure above, and the header's dates follow. */}
									<div className="ml-auto flex items-center gap-2">
										<span className="hidden sm:inline">{m.SPEND_REPORT_PAN_HINT}</span>
										<WindowPanButtons />
									</div>
								</div>
								{/* Separate series, never stacked: a seat is the payment
								    for what it covers, and a sum would bill it twice. */}
								<WindowPanSurface>
									<ResponsiveContainer width="100%" height={180}>
									<AreaChart
										data={chartData}
										margin={{ left: 4, right: 12, top: 4 }}
										className="cursor-pointer"
										onClick={(state) => {
											const label = (state as { activeLabel?: string } | null)?.activeLabel;
											const row = report.overTime.find((r) => r.bucket.slice(5) === label);
											if (row) narrowToBucket(row.bucket, report.granularity === "hour");
										}}
									>
										<CartesianGrid strokeDasharray="3 3" opacity={0.3} />
										<XAxis dataKey="bucket" className="text-xs" stroke="currentColor" minTickGap={24} tickLine={false} />
										<YAxis className="text-xs" stroke="currentColor" width={56} tickFormatter={axisMoney} tickLine={false} />
										<Tooltip formatter={(v) => money(Number(v))} labelClassName="dark:text-stone-700" />
										<Legend />
										<Area
											type="monotone"
											dataKey="coveredValue"
											name={m.SPEND_REPORT_COVERED}
											stroke={SERIES.coveredValue.color}
											fill={SERIES.coveredValue.color}
											fillOpacity={0.15}
											strokeWidth={2}
										/>
										{hasUntracked && (
											<Area
												type="monotone"
												dataKey="untrackedValue"
												name={m.SPEND_REPORT_UNTRACKED}
												stroke={SERIES.untrackedValue.color}
												fill={SERIES.untrackedValue.color}
												fillOpacity={0.12}
												strokeWidth={2}
											/>
										)}
										<Area
											type="monotone"
											dataKey="chargedCost"
											name={m.SPEND_REPORT_CHARGED}
											stroke={SERIES.chargedCost.color}
											fill={SERIES.chargedCost.color}
											fillOpacity={0.2}
											strokeWidth={2}
										/>
										{hasForecast && (
											<Area
												type="monotone"
												dataKey="forecastCharged"
												name={m.SPEND_REPORT_FORECAST}
												stroke={SERIES.chargedCost.color}
												strokeDasharray="5 4"
												fill="none"
												fillOpacity={0}
												strokeWidth={2}
												isAnimationActive={false}
											/>
										)}
									</AreaChart>
									</ResponsiveContainer>
								</WindowPanSurface>
							</div>
						)}
						</>
					}
				/>

				{/* Context, not spend: quiet on purpose. */}
				<div className="mt-4 flex flex-wrap items-baseline gap-x-8 gap-y-2 text-xs text-stone-500 dark:text-stone-400">
					{planValue > 0 ? (
						<span title={m.SPEND_REPORT_PLAN_VALUE_HINT}>
							{m.SPEND_REPORT_PLAN_VALUE(money(planValue))}{" "}
							<span className="rounded-sm border border-stone-300 px-1 py-px text-[10px] uppercase dark:border-stone-700">
								{m.SPEND_REPORT_PLAN_VALUE_NOT_BILLED}
							</span>
						</span>
					) : null}
					<span title={m.SPEND_REPORT_SUBAGENT_GAP}>
						{formatCompactNumber(totals.tokens)} {m.SPEND_REPORT_TOKENS_USED}
					</span>
					<span>
						{m.SPEND_REPORT_REQUESTS_COUNT(totals.responses)}
					</span>
					<span>{windowLabel}</span>
				</div>

				{totals.unpricedResponses === 0 && (totals.unpricedApiResponses ?? 0) > 0 && (
					<div className="mt-4 flex items-start gap-2 rounded-sm border border-stone-200 bg-stone-50 px-3 py-2 text-sm dark:border-stone-800 dark:bg-stone-900/40">
						<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
						<span className="text-stone-600 dark:text-stone-300">
							{m.SPEND_REPORT_UNPRICED_API_NOTE(totals.unpricedApiResponses ?? 0)}{" "}
							<a href="#spend-unpriced" className="text-amber-600 underline dark:text-amber-400">
								{m.SPEND_REPORT_WHAT_IS_MISSING}
							</a>
						</span>
					</div>
				)}
				{totals.unpricedResponses > 0 && (
					// Not a failure — a statement that the figures are smaller
					// than the truth, which a reader needs before quoting them.
					<div className="mt-4 flex items-start gap-2 rounded-sm border border-amber-300 bg-amber-50 px-3 py-2 text-sm dark:border-amber-900/60 dark:bg-amber-950/30">
						<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" />
						<span className="text-stone-600 dark:text-stone-300">
							{m.SPEND_REPORT_UNDERSTATES} {totals.unpricedResponses.toLocaleString()}{" "}
							{m.SPEND_REPORT_UNDERSTATES_DETAIL}{" "}
							<a href="#spend-unpriced" className="text-amber-600 underline dark:text-amber-400">
								{m.SPEND_REPORT_WHAT_IS_MISSING}
							</a>
						</span>
					</div>
				)}
			</>
		);
	}

	const total = totals ? totals.withSubscriptions : 0;

	return (
		<div id="spend-report-top" className={`flex flex-col gap-4 transition-opacity ${stale ? "opacity-50" : ""}`}>
			<Section
				title={m.SPEND_REPORT_TITLE}
				icon={<BarChart3 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />}
				actions={scopeControls}
			>
				{headline}
			</Section>

			{report && totals && !(error && stale) && (
				<>
					<ShadowAI report={report.shadow} onOpenTab={onOpenTab} onOpen={setOpened} />
					<CoveragePanel report={report} onOpenTab={onOpenTab} />
					<DataQualityPanel report={report} />

					{report.unpriced.length > 0 && (
						<Section
							id="spend-unpriced"
							tone="warning"
							title={m.SPEND_REPORT_UNPRICED_TITLE}
							icon={<AlertTriangle className="h-4 w-4 text-amber-500" />}
						>
							<p className="mb-3 max-w-prose text-sm text-stone-500 dark:text-stone-400">
								{m.SPEND_REPORT_UNPRICED_DETAIL}
							</p>
							<div className="overflow-x-auto">
								<table className="w-full min-w-xl text-sm">
									<thead>
										<tr className="border-b border-stone-200 text-left text-stone-500 dark:border-stone-800 dark:text-stone-400">
											<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_MODEL}</th>
											<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_APPLICATION}</th>
											<th className="py-2 pr-4 text-right font-medium">{m.SPEND_REPORT_REQUESTS}</th>
											<th className="py-2 pr-4 text-right font-medium">{m.SPEND_REPORT_TOKENS}</th>
											<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_USED_BY}</th>
											<th className="py-2 pr-4 font-medium">{m.SPEND_REPORT_SEEN}</th>
											<th className="py-2 pr-4 font-medium" />
										</tr>
									</thead>
									<tbody>
										{report.unpriced.map((u) => (
											<tr key={`${u.tool}|${u.model}`} className="border-b border-stone-100 dark:border-stone-900">
												<td className="py-2 pr-4">
													<span className="font-mono text-xs text-stone-900 dark:text-stone-100">{u.model || m.SPEND_REPORT_MODEL_NOT_REPORTED}</span>
													{u.affectsBill === false && (
														<span
															title={m.SPEND_REPORT_UNPRICED_PLAN_COVERED_HINT}
															className="ml-2 rounded-sm border border-stone-300 px-1 py-px text-[10px] uppercase text-stone-500 dark:border-stone-700"
														>
															{m.SPEND_REPORT_UNPRICED_PLAN_COVERED}
														</span>
													)}
												</td>
												<td className="py-2 pr-4 text-xs text-stone-600 dark:text-stone-300">{u.tool}</td>
												<td className="py-2 pr-4 text-right tabular-nums">{u.responses.toLocaleString()}</td>
												<td className="py-2 pr-4 text-right tabular-nums">{formatCompactNumber(u.tokens)}</td>
												<td className="py-2 pr-4 text-stone-500">
													{u.people.length === 0
														? m.SPEND_REPORT_UNATTRIBUTED
														: u.people.slice(0, 3).join(", ") +
															(u.people.length > 3 ? ` +${u.people.length - 3}` : "")}
												</td>
												<td className="py-2 pr-4 text-xs text-stone-500">
													{u.firstSeen.slice(0, 10)} → {u.lastSeen.slice(0, 10)}
												</td>
												<td className="py-2 pr-4">
													{/* SHIELD: drill-down (F6) — the model's sessions, where the unpriced requests are. */}
													{u.model ? (
														<button
															type="button"
															onClick={() => setOpened({ kind: "model", value: u.model, title: m.SPEND_REPORT_KIND_MODEL })}
															className="mr-3 text-xs text-emerald-700 underline underline-offset-2 dark:text-emerald-400"
														>
															{m.SPEND_REPORT_OPEN_SESSIONS_HINT}
														</button>
													) : null}
													{onOpenTab && (
														<button
															onClick={() => onOpenTab("models")}
															className="text-xs text-emerald-700 underline underline-offset-2 dark:text-emerald-400"
														>
															{m.SPEND_REPORT_ADD_PRICE}
														</button>
													)}
												</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</Section>
					)}

					{person ? <PersonSessions person={person} filter={filter} /> : null}

					<VendorSpendSection window={report.window} estimate={totals.apiEquivalent} currency={report.currency || "USD"} />

					{report.byDepartment?.rows.length ? (
						<Breakdown
							title={m.SPEND_REPORT_BY_DEPARTMENT}
							noun={m.SPEND_REPORT_NOUN_DEPARTMENT}
							plural={m.SPEND_REPORT_PLURAL_DEPARTMENTS}
							data={report.byDepartment}
							total={total}
							onPick={(key) => setDepartment((cur) => (cur === key ? "" : key))}
							picked={department}
						/>
					) : null}
					<Breakdown
						title={m.SPEND_REPORT_BY_PERSON}
						noun={m.SPEND_REPORT_NOUN_PERSON}
						plural={m.SPEND_REPORT_PLURAL_PEOPLE}
						countNote={department ? m.SPEND_REPORT_DEPARTMENT_PEOPLE(department) : m.SPEND_REPORT_PEOPLE_COUNT_NOTE(report.byPerson.idle ?? 0)}
						data={department && report.departmentMembers?.[department] ? { ...report.byPerson, rows: report.byPerson.rows.filter((r) => report.departmentMembers![department].includes(r.key)) } : report.byPerson}
						total={total}
						onPick={narrow(setPerson, person)}
						picked={person}
						linkKind="person"
					/>
					<Breakdown
						title={m.SPEND_REPORT_BY_MACHINE}
						noun={m.SPEND_REPORT_NOUN_MACHINE}
						plural={m.SPEND_REPORT_PLURAL_MACHINES}
						countNote={m.SPEND_REPORT_MACHINES_COUNT_NOTE}
						data={report.byMachine}
						total={total}
						onPick={narrow(setMachine, machine)}
						picked={machine}
						linkKind="computer"
					/>
					<Breakdown
						title={m.SPEND_REPORT_BY_PROJECT}
						noun={m.SPEND_REPORT_NOUN_PROJECT}
						plural={m.SPEND_REPORT_PLURAL_PROJECTS}
						data={report.byProject}
						total={total}
						onOpen={(key) => setOpened({ kind: "project", value: key, title: m.SPEND_REPORT_KIND_PROJECT })}
					/>
					<div className="grid gap-4 xl:grid-cols-2">
						<Breakdown
							title={m.SPEND_REPORT_BY_MODEL}
							noun={m.SPEND_REPORT_NOUN_MODEL}
							plural={m.SPEND_REPORT_PLURAL_MODELS}
							data={report.byModel}
							total={total}
							onOpen={(key) => setOpened({ kind: "model", value: key, title: m.SPEND_REPORT_KIND_MODEL })}
						/>
						<Breakdown
							title={m.SPEND_REPORT_BY_TOOL}
							noun={m.SPEND_REPORT_NOUN_TOOL}
							plural={m.SPEND_REPORT_PLURAL_TOOLS}
							labelFor={(key) => usageToolLabel(key)}
							data={report.byTool}
							total={total}
							onOpen={(key) => setOpened({ kind: "tool", value: key, title: m.SPEND_REPORT_KIND_TOOL })}
						/>
					</div>

					<Outcomes
						projects={report.output}
						onOpen={(repository) => setOpened({ kind: "repository", value: repository, title: m.SPEND_REPORT_KIND_REPOSITORY })}
					/>
				</>
			)}

			<DrilldownPanel
				target={opened}
				window={report ? report.window : null}
				subject={{ userName: person || undefined, hostName: machine || undefined }}
				figures={openedFigures}
				onClose={() => setOpened(null)}
			>
				{opened && openedScope ? (
					<SessionsBehind
						compact
						id="spend-report-opened-sessions"
						scope={openedScope}
						title={m.SPEND_REPORT_SESSIONS_BEHIND_TITLE(opened.kind === "repository" ? shortRepo(opened.value) : opened.value)}
						detail={m.SPEND_REPORT_SESSIONS_BEHIND_DETAIL}
						filter={filter}
					/>
				) : null}
			</DrilldownPanel>
		</div>
	);
}
