"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import BotCheckAllowanceNotice from "@/components/(playground)/bot-check/allowance-notice";
import ChartFrame, { type ChartState } from "@/components/charts/chart-frame";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { BotCheckAllowanceView } from "@/lib/billing/bot-check";
import type { BotCheckAnalytics, BotCheckRange, CountRow } from "@/lib/platform/bot-check/analytics";
import type { BotCheckVerdict } from "@/lib/platform/bot-check/types";
import { cn } from "@/lib/utils";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";

// SHIELD: Shield360 Bot Check — the analytics tab: how the environment's checks
// went over a window, for every site or one. Every number is a siteverify call
// (lib/platform/bot-check/analytics.ts); the route checks the caller's
// permission and environment. Presentation only.

const m = getMessage();

const RANGES: BotCheckRange[] = ["24h", "7d", "30d"];
// Stacked bottom to top: people first, bots on top where they stand out.
const SERIES: BotCheckVerdict[] = ["human", "signed_in", "verified_agent", "unknown", "likely_bot"];
const COLORS: Record<BotCheckVerdict, string> = { human: "#10b981", signed_in: "#38bdf8", verified_agent: "#a78bfa", unknown: "#a8a29e", likely_bot: "#f43f5e" };
export const VERDICT_LABELS: Record<BotCheckVerdict, string> = {
	human: m.BOT_CHECK_VERDICT_HUMAN,
	verified_agent: m.BOT_CHECK_VERDICT_AGENT,
	signed_in: m.BOT_CHECK_VERDICT_SIGNED_IN,
	likely_bot: m.BOT_CHECK_VERDICT_BOT,
	unknown: m.BOT_CHECK_VERDICT_UNKNOWN,
};

const CARD = "rounded-md border border-stone-200 p-3 dark:border-stone-800";
const HEADING = "mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400";
const MUTED = "text-sm text-stone-500 dark:text-stone-400";
const SEGMENT = "px-2.5 py-1 text-xs font-medium transition-colors first:rounded-l last:rounded-r";

type Load = { state: "loading" | "ok" | "denied" | "error"; data: BotCheckAnalytics | null; allowance: BotCheckAllowanceView | null };

/** Challenges that reached siteverify, of those issued; never above 100% (counts are written in batches). */
const completion = (redeemed: number, issued: number) => (issued ? `${Math.min(100, (redeemed / issued) * 100).toFixed(1)}%` : "—");
const share = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toFixed(part && part / whole < 0.01 ? 2 : 1)}%` : "—");

export function bucketLabel(at: string, bucket: "hour" | "day") {
	const d = new Date(at);
	return bucket === "day"
		? d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
		: d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" });
}

function Kpi({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
	return (
		<div className="flex min-w-36 flex-1 flex-col gap-0.5 rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
			<span className="text-xs text-stone-500 dark:text-stone-400">{label}</span>
			<span className={cn("text-xl font-semibold tabular-nums", tone)}>{value}</span>
			{hint ? <span className="text-xs text-stone-500 dark:text-stone-400">{hint}</span> : null}
		</div>
	);
}

function TopList({ title, rows, label, empty }: { title: string; rows: CountRow[]; label?: (value: string) => string; empty: string }) {
	return (
		<section aria-label={title} className={CARD}>
			<h3 className={HEADING}>{title}</h3>
			{rows.length === 0 ? (
				<p className={MUTED}>{empty}</p>
			) : (
				<ul className="flex flex-col gap-1 text-xs">
					{rows.map((row) => (
						<li key={row.value} className="flex justify-between gap-2">
							<span className="truncate" title={row.value}>
								{label ? label(row.value) : row.value}
							</span>
							<span className="tabular-nums">{row.count.toLocaleString()}</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

export default function BotCheckAnalyticsView({ onManageSites }: { onManageSites: () => void }) {
	const router = useRouter();
	const [range, setRange] = useState<BotCheckRange>("24h");
	const [siteId, setSiteId] = useState("");
	const [load, setLoad] = useState<Load>({ state: "loading", data: null, allowance: null });
	// The site picker's choices, from the last answer for every site: one site's answer lists only it.
	const [options, setOptions] = useState<Array<{ id: string; name: string }>>([]);
	const seq = useRef(0);
	// Read again when the environment changes (the switcher pings the new one).
	const pingStatus = useRootStore(getPingStatus);

	const run = useCallback(async () => {
		const mine = ++seq.current;
		const params = new URLSearchParams({ range });
		if (siteId) params.set("site", siteId);
		setLoad((prev) => ({ ...prev, state: "loading" }));
		let next: Load;
		try {
			const res = await fetch(`/api/bot-check/analytics?${params.toString()}`, { cache: "no-store" });
			const json = (await res.json().catch(() => ({}))) as { data?: BotCheckAnalytics; allowance?: BotCheckAllowanceView | null };
			if (res.status === 401 || res.status === 403) next = { state: "denied", data: null, allowance: null };
			else if (res.status === 404 && siteId) {
				// The site was deleted or belongs to another environment: show them all.
				setSiteId("");
				return;
			} else if (!res.ok || !json.data) next = { state: "error", data: null, allowance: null };
			else next = { state: "ok", data: json.data, allowance: json.allowance ?? null };
		} catch {
			next = { state: "error", data: null, allowance: null };
		}
		if (mine !== seq.current) return;
		setLoad(next);
		if (next.data && !siteId) setOptions(next.data.sites.map(({ id, name }) => ({ id, name })));
	}, [range, siteId]);

	useEffect(() => {
		if (pingStatus === "success") void run();
	}, [run, pingStatus]);

	const d = load.data;
	if (load.state === "denied") return <p className={MUTED}>{m.BOT_CHECK_NO_ACCESS}</p>;
	if (load.state === "error" && !d)
		return (
			<div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
				{m.BOT_CHECK_ANALYTICS_FAILED}
				<Button size="sm" variant="outline" onClick={() => void run()}>
					{m.BOT_CHECK_RETRY}
				</Button>
			</div>
		);

	const t = d?.totals;
	const chartState: ChartState = !d ? "loading" : t?.checks ? "ready" : "empty";
	const sites = d?.sites ?? [];
	const noSites = d !== null && sites.length === 0 && !siteId;
	const rangeLabel = m.BOT_CHECK_RANGE_LABELS[range];

	return (
		<div className="flex flex-col gap-4" data-testid="bot-check-analytics">
			<BotCheckAllowanceNotice allowance={load.allowance} />
			<div className="flex flex-wrap items-center gap-2">
				<div role="group" aria-label={m.BOT_CHECK_RANGE} className="inline-flex rounded-sm border border-stone-200 dark:border-stone-700">
					{RANGES.map((r) => (
						<button
							key={r}
							type="button"
							aria-pressed={range === r}
							onClick={() => setRange(r)}
							className={cn(SEGMENT, range === r ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800")}
						>
							{m.BOT_CHECK_RANGE_LABELS[r]}
						</button>
					))}
				</div>
				<label className="flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					{m.BOT_CHECK_SITE_FILTER}
					<select
						value={siteId}
						onChange={(e) => setSiteId(e.target.value)}
						className="h-7 rounded-sm border border-stone-200 bg-white px-2 text-xs text-stone-900 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100"
					>
						<option value="">{m.BOT_CHECK_SITE_FILTER_ALL}</option>
						{options.map((site) => (
							<option key={site.id} value={site.id}>
								{site.name}
							</option>
						))}
					</select>
				</label>
				{load.state === "loading" && d ? <span className={MUTED}>{m.CHART_LOADING}</span> : null}
			</div>

			{noSites ? (
				<section className={`${CARD} flex flex-col items-start gap-2`}>
					<h2 className="text-base font-semibold">{m.BOT_CHECK_EMPTY_TITLE}</h2>
					<p className={MUTED}>{m.BOT_CHECK_ANALYTICS_NO_SITES}</p>
					<Button size="sm" onClick={onManageSites}>
						{m.BOT_CHECK_ADD_SITE}
					</Button>
				</section>
			) : (
				<>
					<section aria-label={m.BOT_CHECK_ANALYTICS_KPIS} className="flex flex-wrap gap-2">
						<Kpi label={m.BOT_CHECK_KPI_ISSUED} value={t ? t.issued.toLocaleString() : "—"} hint={m.BOT_CHECK_KPI_ISSUED_HINT} />
						<Kpi label={m.BOT_CHECK_KPI_COMPLETION} value={t ? completion(t.redeemed, t.issued) : "—"} hint={t ? m.BOT_CHECK_KPI_COMPLETION_HINT(t.redeemed) : undefined} />
						<Kpi label={m.BOT_CHECK_KPI_CHECKS} value={t ? t.checks.toLocaleString() : "—"} hint={m.BOT_CHECK_KPI_CHECKS_HINT} />
						<Kpi label={m.BOT_CHECK_KPI_PASS_RATE} value={t ? share(t.passed, t.checks) : "—"} hint={t ? m.BOT_CHECK_KPI_PASSED(t.passed) : undefined} tone="text-emerald-700 dark:text-emerald-400" />
						<Kpi label={m.BOT_CHECK_TILE_FAILED} value={t ? t.failed.toLocaleString() : "—"} hint={t ? share(t.failed, t.checks) : undefined} tone={t?.failed ? "text-amber-700 dark:text-amber-400" : undefined} />
						<Kpi label={m.BOT_CHECK_TILE_BOTS} value={t ? t.byVerdict.likely_bot.toLocaleString() : "—"} hint={t ? share(t.byVerdict.likely_bot, t.checks) : undefined} tone={t?.byVerdict.likely_bot ? "text-rose-700 dark:text-rose-400" : undefined} />
						<Kpi label={m.BOT_CHECK_TILE_AGENTS} value={t ? t.byVerdict.verified_agent.toLocaleString() : "—"} />
						<Kpi label={m.BOT_CHECK_KPI_VISITORS} value={t ? t.visitors.toLocaleString() : "—"} hint={m.BOT_CHECK_KPI_VISITORS_HINT} />
					</section>

					<ChartFrame
						title={m.BOT_CHECK_CHART_TITLE}
						measure={m.BOT_CHECK_CHART_MEASURE}
						period={rangeLabel}
						scope={siteId ? (options.find((s) => s.id === siteId)?.name ?? "") : m.BOT_CHECK_SITE_FILTER_ALL}
						state={chartState}
						onRetry={() => void run()}
						error={m.BOT_CHECK_ANALYTICS_FAILED}
						empty={m.BOT_CHECK_ANALYTICS_EMPTY}
						table={
							<div className="max-h-64 overflow-auto">
								<table className="w-full text-xs">
									<thead>
										<tr className="text-left text-stone-500">
											<th className="py-1 pr-2 font-medium">{m.BOT_CHECK_COL_TIME}</th>
											{SERIES.map((v) => (
												<th key={v} className="py-1 pr-2 text-right font-medium">
													{VERDICT_LABELS[v]}
												</th>
											))}
											<th className="py-1 pr-2 text-right font-medium">{m.BOT_CHECK_TILE_FAILED}</th>
											<th className="py-1 pr-2 text-right font-medium">{m.BOT_CHECK_KPI_ISSUED}</th>
										</tr>
									</thead>
									<tbody>
										{(d?.series ?? []).map((row) => (
											<tr key={row.at} className="border-t border-stone-100 dark:border-stone-800">
												<td className="py-1 pr-2">{bucketLabel(row.at, d!.bucket)}</td>
												{SERIES.map((v) => (
													<td key={v} className="py-1 pr-2 text-right tabular-nums">
														{row[v]}
													</td>
												))}
												<td className="py-1 pr-2 text-right tabular-nums">{row.failed}</td>
												<td className="py-1 pr-2 text-right tabular-nums">{row.issued}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						}
					>
						<div className="h-56 w-full">
							<ResponsiveContainer width="100%" height="100%">
								<BarChart
									data={d?.series ?? []}
									margin={{ top: 4, right: 4, bottom: 0, left: -16 }}
									barCategoryGap={1}
									className="cursor-pointer"
									onClick={(state) => {
										// SHIELD: drill-down (drill3) — a bar opens Edge's bot events for exactly its time.
										const series = d?.series ?? [];
										const i = Number((state as { activeTooltipIndex?: number | string } | null)?.activeTooltipIndex);
										const row = Number.isInteger(i) ? series[i] : undefined;
										const start = row ? Date.parse(row.at) : NaN;
										if (!Number.isFinite(start)) return;
										const next = series[i + 1] ? Date.parse(series[i + 1].at) : NaN;
										const end = Number.isFinite(next) && next > start ? next : start + (d?.bucket === "day" ? 86_400_000 : 3_600_000);
										router.push(`/security/waf?${new URLSearchParams({ category: "bots", from: new Date(start).toISOString(), to: new Date(end).toISOString() }).toString()}`);
									}}
								>
									<CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
									<XAxis dataKey="at" tick={{ fontSize: 10 }} tickLine={false} axisLine={false} minTickGap={32} tickFormatter={(v: string) => bucketLabel(v, d?.bucket ?? "hour")} />
									<YAxis tick={{ fontSize: 10 }} tickLine={false} axisLine={false} allowDecimals={false} width={40} />
									<Tooltip cursor={{ fillOpacity: 0.08 }} contentStyle={{ fontSize: 12 }} labelFormatter={(v: string) => bucketLabel(v, d?.bucket ?? "hour")} />
									<Legend wrapperStyle={{ fontSize: 11 }} />
									{SERIES.map((v) => (
										<Bar key={v} dataKey={v} name={VERDICT_LABELS[v]} stackId="v" fill={COLORS[v]} isAnimationActive={false} />
									))}
								</BarChart>
							</ResponsiveContainer>
						</div>
					</ChartFrame>

					{sites.length ? (
						<section aria-label={m.BOT_CHECK_ANALYTICS_SITES} className="flex flex-col gap-2">
							<h3 className={HEADING}>{m.BOT_CHECK_ANALYTICS_SITES}</h3>
							<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
								<table className="w-full text-left text-xs">
									<thead className="bg-stone-50 text-stone-500 dark:bg-stone-900 dark:text-stone-400">
										<tr>
											<th scope="col" className="px-3 py-2 font-medium">{m.BOT_CHECK_COL_NAME}</th>
											<th scope="col" className="px-3 py-2 text-right font-medium">{m.BOT_CHECK_KPI_ISSUED}</th>
											<th scope="col" className="px-3 py-2 text-right font-medium">{m.BOT_CHECK_KPI_COMPLETION}</th>
											<th scope="col" className="px-3 py-2 text-right font-medium">{m.BOT_CHECK_KPI_CHECKS}</th>
											<th scope="col" className="px-3 py-2 text-right font-medium">{m.BOT_CHECK_KPI_PASS_RATE}</th>
											<th scope="col" className="px-3 py-2 text-right font-medium">{m.BOT_CHECK_TILE_FAILED}</th>
											<th scope="col" className="px-3 py-2 text-right font-medium">{m.BOT_CHECK_TILE_BOTS}</th>
										</tr>
									</thead>
									<tbody>
										{sites.map((site) => (
											<tr key={site.id} className="border-t border-stone-200 dark:border-stone-800" data-testid="bot-check-analytics-site">
												<td className="px-3 py-2">
													<button type="button" className="font-medium underline-offset-2 hover:underline" onClick={() => setSiteId(site.id)}>
														{site.name}
													</button>
												</td>
												<td className="px-3 py-2 text-right tabular-nums">{site.issued.toLocaleString()}</td>
												<td className="px-3 py-2 text-right tabular-nums">{completion(site.redeemed, site.issued)}</td>
												<td className="px-3 py-2 text-right tabular-nums">{site.checks.toLocaleString()}</td>
												<td className="px-3 py-2 text-right tabular-nums">{share(site.checks - site.failed, site.checks)}</td>
												<td className="px-3 py-2 text-right tabular-nums">{site.failed.toLocaleString()}</td>
												<td className={cn("px-3 py-2 text-right tabular-nums", site.likelyBots && "text-rose-700 dark:text-rose-400")}>{site.likelyBots.toLocaleString()}</td>
											</tr>
										))}
									</tbody>
								</table>
							</div>
						</section>
					) : null}

					<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
						<section aria-label={m.BOT_CHECK_ANALYTICS_HOSTS} className={CARD}>
							<h3 className={HEADING}>{m.BOT_CHECK_ANALYTICS_HOSTS}</h3>
							{d?.hostnames.length ? (
								<table className="w-full text-xs">
									<thead>
										<tr className="text-left text-stone-500">
											<th className="py-1 font-medium">{m.BOT_CHECK_COL_HOST}</th>
											<th className="py-1 text-right font-medium">{m.BOT_CHECK_KPI_CHECKS}</th>
											<th className="py-1 text-right font-medium">{m.BOT_CHECK_TILE_FAILED}</th>
										</tr>
									</thead>
									<tbody>
										{d.hostnames.map((h) => (
											<tr key={h.value} className="border-t border-stone-100 dark:border-stone-800">
												<td className="max-w-48 truncate py-1" title={h.value}>
													{h.value}
												</td>
												<td className="py-1 text-right tabular-nums">{h.count.toLocaleString()}</td>
												<td className="py-1 text-right tabular-nums">{h.failed.toLocaleString()}</td>
											</tr>
										))}
									</tbody>
								</table>
							) : (
								<p className={MUTED}>{m.BOT_CHECK_ANALYTICS_NONE}</p>
							)}
						</section>
						<TopList title={m.BOT_CHECK_ANALYTICS_ERRORS} rows={d?.errors ?? []} label={(v) => m.BOT_CHECK_ERROR_LABELS[v] ?? v} empty={m.BOT_CHECK_ANALYTICS_NONE} />
						<TopList title={m.BOT_CHECK_ANALYTICS_SIGNALS} rows={d?.signals ?? []} label={(v) => m.BOT_CHECK_SIGNAL_LABELS[v] ?? v} empty={m.BOT_CHECK_ANALYTICS_NONE} />
						<TopList title={m.BOT_CHECK_ANALYTICS_AGENTS} rows={d?.agents ?? []} empty={m.BOT_CHECK_ANALYTICS_NONE} />
						{d?.scopes.length ? <TopList title={m.BOT_CHECK_ANALYTICS_SCOPES} rows={d.scopes} empty={m.BOT_CHECK_ANALYTICS_NONE} /> : null}
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.BOT_CHECK_ANALYTICS_FOOTNOTE}</p>
				</>
			)}
		</div>
	);
}

