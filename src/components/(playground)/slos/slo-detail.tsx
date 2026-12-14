"use client";

/**
 * SHIELD: one SLO — its SLI over the window, the error budget burning down,
 * the burn rate of each alert tier, and the burn-rate alerts that fired.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { appTracesHref } from "@/lib/platform/spend/app-cost-shared";
import { serviceTracesWindowHref } from "@/lib/apm/drill";
import { useRouter } from "next/navigation";
import { ArrowLeft, BellPlus, Download, Pencil, Target, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Area, AreaChart, CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import { useDynamicBreadcrumbs } from "@/utils/hooks/useBreadcrumbs";
import { getRequestHeaders } from "@/utils/api";
import { alertsApi, Empty, Failed, Forbidden, Loading, SeverityBadge, useAlertsData } from "@/components/(playground)/alerts/parts";
import type { SloDetailView, SloView } from "@/lib/slo/shared";
import SloFormDialog from "./slo-form";
import { StatusBadge, budgetTone, burnText, percentText } from "./parts";
import { statusOf } from "./slos-page";
// SHIELD: Rex panel — ask about this SLO beside the page.
import AskRexButton from "@/components/(playground)/rex-panel/ask-rex-button";

/** SHIELD: drill-down (drill3) — with `href`, the figure opens the spans it is computed from. */
function Stat({ label, value, tone, href }: { label: string; value: React.ReactNode; tone?: string; href?: string | null }) {
	const body = (
		<>
			<dt className="text-xs text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className={`mt-1 text-lg font-semibold tabular-nums ${tone || "text-stone-900 dark:text-stone-100"}`}>{value}</dd>
		</>
	);
	if (!href) return <div className="rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-800 dark:bg-stone-900">{body}</div>;
	return (
		<Link href={href} className="block rounded-lg border border-stone-200 bg-white p-3 hover:shadow-md dark:border-stone-800 dark:bg-stone-900">
			{body}
		</Link>
	);
}

export default function SloDetail({ id }: { id: string }) {
	const m = getMessage();
	const router = useRouter();
	const [load, reload] = useAlertsData<SloDetailView>(`/api/telemetry/slos/${encodeURIComponent(id)}`);
	const [editing, setEditing] = useState(false);
	const [busy, setBusy] = useState(false);
	useDynamicBreadcrumbs({ title: load.state === "ready" ? load.data.name : m.SLO_TITLE }, [load.state === "ready" ? load.data.name : ""]);

	const points = useMemo(
		() =>
			load.state === "ready"
				? load.data.points.map((p) => ({
						at: formatDateTime(p.at, load.data.windowDays <= 7 ? { dateStyle: "short", timeStyle: "short" } : { dateStyle: "medium" }),
						rawAt: Date.parse(String(p.at)),
						sli: p.sli === null ? null : Math.round(p.sli * 100_000) / 1000,
						budget: p.budgetRemaining === null ? null : Math.round(p.budgetRemaining * 1000) / 10,
					}))
				: [],
		[load]
	);

	// SHIELD: drill-down (drill3) — a point opens the service's spans in that point's window, the requests the SLO counted.
	const openPoint = (state: unknown) => {
		if (load.state !== "ready" || !load.data.service) return;
		const i = Number((state as { activeTooltipIndex?: number | string } | null)?.activeTooltipIndex);
		const p = Number.isInteger(i) ? points[i] : undefined;
		if (!p || !Number.isFinite(p.rawAt)) return;
		const next = points[i + 1]?.rawAt;
		router.push(serviceTracesWindowHref(load.data.service, { start: p.rawAt, end: next && next > p.rawAt ? next : p.rawAt + 3_600_000 }));
	};

	const header = (
		<FeaturePageHeader
			eyebrow={m.SLO_TITLE}
			title={load.state === "ready" ? load.data.name : m.SLO_TITLE}
			description={load.state === "ready" ? load.data.description || m.SLO_DETAIL_PURPOSE(load.data.service) : m.SLO_DESCRIPTION}
			icon={<Target className="h-4 w-4" />}
			leading={
				<Link href="/telemetry/slos" aria-label={m.SLO_BACK} title={m.SLO_BACK} className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-stone-200 text-stone-600 hover:bg-stone-100 dark:border-stone-800 dark:text-stone-300 dark:hover:bg-stone-800">
					<ArrowLeft className="h-3.5 w-3.5" />
				</Link>
			}
			actions={
				load.state === "ready" ? (
					<div className="flex flex-wrap gap-2">
						<AskRexButton item={{ kind: "slo", id: load.data.id }} />
						<Button size="sm" variant="outline" onClick={() => void exportYaml()}>
							<Download className="mr-1 h-4 w-4" aria-hidden />
							{m.SLO_EXPORT}
						</Button>
						{load.data.canManage ? (
							<>
								<Button size="sm" variant="outline" onClick={() => setEditing(true)}>
									<Pencil className="mr-1 h-4 w-4" aria-hidden />
									{m.SLO_EDIT}
								</Button>
								<Button size="sm" variant="outline" aria-label={m.SLO_DELETE} onClick={() => void remove()} disabled={busy}>
									<Trash2 className="h-4 w-4" aria-hidden />
								</Button>
							</>
						) : null}
					</div>
				) : null
			}
		/>
	);

	// The export carries the environment in headers, so it is fetched, not linked.
	const exportYaml = async () => {
		try {
			const response = await fetch(`/api/telemetry/slos/${encodeURIComponent(id)}/openslo`, { cache: "no-store", headers: getRequestHeaders() });
			if (!response.ok) throw new Error(((await response.json().catch(() => ({}))) as { err?: string }).err || m.ALERTS_LOAD_FAILED);
			const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "slo.openslo.yaml";
			const url = URL.createObjectURL(await response.blob());
			const link = document.createElement("a");
			link.href = url;
			link.download = name;
			link.click();
			URL.revokeObjectURL(url);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		}
	};

	const remove = async () => {
		if (!window.confirm(m.SLO_CONFIRM_DELETE)) return;
		setBusy(true);
		try {
			await alertsApi(`/api/telemetry/slos/${encodeURIComponent(id)}`, { method: "DELETE" });
			router.push("/telemetry/slos");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};

	const addRules = async () => {
		setBusy(true);
		try {
			await alertsApi(`/api/telemetry/slos/${encodeURIComponent(id)}/alert-rules`, { method: "POST", body: JSON.stringify({}) });
			toast.success(m.SLO_RULES_ADDED);
			reload();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setBusy(false);
		}
	};

	if (load.state !== "ready") {
		return (
			<div className="flex h-full w-full flex-col overflow-hidden">
				{header}
				<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					{load.state === "loading" ? <Loading /> : null}
					{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
					{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				</section>
			</div>
		);
	}

	const d = load.data;
	const snap = d.snapshot;
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			{header}
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{d.lastError ? (
					<div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
						{m.SLO_READ_FAILED(d.lastError)}
					</div>
				) : null}
				{snap && !snap.complete ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.SLO_CATCHING_UP}</p> : null}
				<dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
					<Stat href={d.service ? appTracesHref(d.service) : null} label={m.SLO_COL_STATUS} value={<StatusBadge status={statusOf(d)} />} />
					<Stat href={d.service ? appTracesHref(d.service) : null} label={m.SLO_STAT_SLI(d.windowDays)} value={percentText(snap?.sli)} />
					{/* noDrill: the target is the SLO's own setting, not a measurement. */}
					<Stat label={m.SLO_STAT_TARGET} value={`${d.target}%`} />
					<Stat href={d.service ? appTracesHref(d.service) : null} label={m.SLO_COL_BUDGET} value={percentText(snap?.budgetRemaining, 1)} tone={budgetTone(snap?.budgetRemaining)} />
					<Stat href={d.service ? appTracesHref(d.service) : null} label={m.SLO_COL_BURN} value={burnText(snap?.burnRate)} />
				</dl>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.SLO_DEFINITION(m.SLO_INDICATOR_LABELS[d.indicator], d.service, d.latencyThresholdMs, (snap?.good ?? 0).toLocaleString("en-US"), (snap?.total ?? 0).toLocaleString("en-US"))}
				</p>
				{/* SHIELD: drill-down — the SLO's numbers come from this service's spans: open them. */}
				{d.service ? (
					<Link href={appTracesHref(d.service)} className="w-fit text-sm font-medium text-sky-700 hover:underline dark:text-sky-400">
						{m.SLO_OPEN_TRACES(d.service)}
					</Link>
				) : null}

				<div className="grid gap-4 lg:grid-cols-2">
					<Panel title={m.SLO_CHART_SLI}>
						{points.some((p) => p.sli !== null) ? (
							<div className="h-56 w-full" aria-label={m.SLO_CHART_SLI}>
								<ResponsiveContainer width="100%" height="100%">
									<LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} className="cursor-pointer" onClick={openPoint}>
										<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
										<XAxis dataKey="at" tick={{ fontSize: 11 }} minTickGap={24} />
										<YAxis tick={{ fontSize: 11 }} width={56} unit="%" domain={["auto", 100]} />
										<Tooltip />
										<ReferenceLine y={d.target} stroke="#f59e0b" strokeDasharray="4 4" label={{ value: m.SLO_STAT_TARGET, fontSize: 11, position: "insideBottomRight" }} />
										<Line type="monotone" dataKey="sli" name={m.SLO_SERIES_SLI} stroke="#0ea5e9" dot={false} connectNulls />
									</LineChart>
								</ResponsiveContainer>
							</div>
						) : (
							<Empty>{m.SLO_NO_EVENTS}</Empty>
						)}
					</Panel>
					<Panel title={m.SLO_CHART_BUDGET}>
						{points.some((p) => p.budget !== null) ? (
							<div className="h-56 w-full" aria-label={m.SLO_CHART_BUDGET}>
								<ResponsiveContainer width="100%" height="100%">
									<AreaChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} className="cursor-pointer" onClick={openPoint}>
										<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" />
										<XAxis dataKey="at" tick={{ fontSize: 11 }} minTickGap={24} />
										<YAxis tick={{ fontSize: 11 }} width={48} unit="%" />
										<Tooltip />
										<ReferenceLine y={0} stroke="#ef4444" />
										<Area type="stepAfter" dataKey="budget" name={m.SLO_SERIES_BUDGET} stroke="#10b981" fill="#10b981" fillOpacity={0.15} connectNulls />
									</AreaChart>
								</ResponsiveContainer>
							</div>
						) : (
							<Empty>{m.SLO_NO_EVENTS}</Empty>
						)}
					</Panel>
				</div>

				<Panel title={m.SLO_TIERS_TITLE}>
					<p className="mb-2 text-xs text-stone-500 dark:text-stone-400">{m.SLO_TIERS_HELP}</p>
					<div className="overflow-x-auto">
						<table className="w-full text-left text-sm">
							<thead className="text-xs text-stone-500 dark:text-stone-400">
								<tr>
									<th className="py-1.5 pr-3 font-medium">{m.SLO_COL_TIER}</th>
									<th className="py-1.5 pr-3 font-medium">{m.SLO_COL_FACTOR}</th>
									<th className="py-1.5 pr-3 font-medium">{m.SLO_COL_LONG}</th>
									<th className="py-1.5 pr-3 font-medium">{m.SLO_COL_SHORT}</th>
									<th className="py-1.5 font-medium">{m.SLO_COL_FIRING}</th>
								</tr>
							</thead>
							<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
								{(snap?.tiers || []).map((t) => (
									<tr key={t.id}>
										<td className="py-1.5 pr-3">{m.SLO_TIER_LABELS[t.alert]}</td>
										<td className="py-1.5 pr-3 tabular-nums">{burnText(t.factor)}</td>
										<td className="py-1.5 pr-3 tabular-nums">
											{burnText(t.longBurn)} <span className="text-xs text-stone-500 dark:text-stone-400">{m.SLO_OVER(m.SLO_DURATION(t.longMinutes))}</span>
										</td>
										<td className="py-1.5 pr-3 tabular-nums">
											{burnText(t.shortBurn)} <span className="text-xs text-stone-500 dark:text-stone-400">{m.SLO_OVER(m.SLO_DURATION(t.shortMinutes))}</span>
										</td>
										<td className={`py-1.5 ${t.firing ? "font-medium text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>{t.firing ? m.SLO_FIRING : m.SLO_NOT_FIRING}</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				</Panel>

				<Panel
					title={m.SLO_ALERTS_TITLE}
					actions={
						d.canManage && !d.rules.length ? (
							<Button size="sm" variant="outline" disabled={busy} onClick={() => void addRules()}>
								<BellPlus className="mr-1 h-4 w-4" aria-hidden />
								{m.SLO_ADD_RULES}
							</Button>
						) : (
							<Button size="sm" variant="ghost" asChild>
								<Link href="/alerts/rules">{m.SLO_OPEN_RULES}</Link>
							</Button>
						)
					}
				>
					{d.rules.length ? (
						<p className="mb-3 text-xs text-stone-500 dark:text-stone-400">{m.SLO_RULES_LIST(d.rules.map((r) => `${r.name}${r.enabled ? "" : ` (${m.SLO_RULE_OFF})`}`).join(", "))}</p>
					) : (
						<p className="mb-3 text-xs text-stone-500 dark:text-stone-400">{m.SLO_NO_RULES}</p>
					)}
					{d.alerts.length ? (
						<ul className="divide-y divide-stone-100 text-sm dark:divide-stone-800">
							{d.alerts.map((a) => (
								<li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
									<span className="flex min-w-0 items-center gap-2">
										<SeverityBadge severity={a.severity} />
										<Link href="/alerts" className="truncate hover:underline">
											{a.title}
										</Link>
									</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">
										{formatDateTime(a.firedAt)}
										{a.resolvedAt ? ` → ${formatDateTime(a.resolvedAt)}` : ` · ${m.SLO_ALERT_OPEN}`}
									</span>
								</li>
							))}
						</ul>
					) : (
						<Empty>{m.SLO_NO_ALERTS}</Empty>
					)}
				</Panel>
			</section>
			{editing ? (
				<SloFormDialog
					initial={d as SloView}
					onClose={() => setEditing(false)}
					onSaved={() => {
						setEditing(false);
						reload();
					}}
				/>
			) : null}
		</div>
	);
}
