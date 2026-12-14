"use client";

// SHIELD: problem investigation — the right-side panel a timeline entry, a
// signal, the root cause's recent change or one of its top errors opens.
//
//   root cause   "what changed": the hour before the start against the
//                degraded window — why (causes ranked by a fixed rule, each
//                with its evidence; Rex explains on request, advisory), RED
//                before and after with the baseline band, changes near the
//                start, endpoints, dependencies, errors, log patterns and
//                lines, infrastructure, cost, and example traces
//   anomaly or   the metric ±1–2 h with its expected band, threshold and the
//   error jump   spike marked; expected against observed; what contributed;
//                traces and logs at the spike
//   alert        its rule, condition, values and firing window; traces and logs
//   elsewhere    a record another workspace owns (a security detection, a
//                WAF or RASP alert): what was seen, when, how often, where.
//                Read-only, and no link out of Engineering.
//
// A trace or log line opens inside the panel (the detail panel's own tabs),
// with a way back. Esc closes; the panel's address is the page's ?event=.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, Loader2, X } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { useApm } from "@/components/(playground)/apm/use-apm";
import { fmtCount, fmtMs, fmtPct } from "@/components/(playground)/apm/format";
import { logPanelTabs, spanPanelTabs, useSpanRecord } from "@/components/(playground)/detail-panel/record-panels";
import type { DetailPanelTab } from "@/components/(playground)/detail-panel/detail-side-panel";
import CostChip from "@/components/(playground)/cost/cost-chip";
import { useEntityCosts } from "@/components/(playground)/cost/use-entity-costs";
import { useOwnPage, useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { patternLogsHref, serviceTracesWindowHref } from "@/lib/apm/drill";
import { templateSearchText } from "@/lib/platform/analyst/log-patterns/view";
import { ENTITY_COST_API, entityCostQuery } from "@/lib/platform/cost/entity-cost-shared";
import { traceRecordHref } from "@/lib/command/engineering/view";
import { formatSignalValue, signalLabel } from "@/lib/behavior/describe";
import type { ProblemDetailView } from "@/lib/problems/shared";
import {
	investigationUrl,
	parseEventId,
	type AlertInvestigation,
	type ChangedRow,
	type Investigation,
	type InvestigationSection,
	type LikelyCause,
	type LogRow,
	type MetricInvestigation,
	type OwnedElsewhere,
	type PatternChange,
	type RootInvestigation,
	type SignalFacts,
	type SignalInvestigation,
	type TraceRef,
} from "@/lib/problems/investigation-shared";
import InvestigationChart from "./investigation-chart";

const time = (ms: number) => new Date(ms).toLocaleString();
const clock = (ms: number) => new Date(ms).toLocaleTimeString();
const node = (id: string) => id.slice(id.indexOf(":") + 1);

type Drill = { kind: "trace"; ref: TraceRef } | { kind: "log"; row: LogRow };

function Section({ id, title, children, note }: { id: string; title: string; children: ReactNode; note?: ReactNode }) {
	return (
		<section id={`inv-${id}`} aria-labelledby={`inv-${id}-title`} className="flex scroll-mt-4 flex-col gap-2 border-t border-stone-200 pt-3 first:border-t-0 first:pt-0 dark:border-stone-800">
			<h3 id={`inv-${id}-title`} tabIndex={-1} className="text-xs font-semibold uppercase tracking-wide text-stone-500 outline-hidden dark:text-stone-400">
				{title}
			</h3>
			{note ? <p className="text-[11px] text-stone-500 dark:text-stone-400">{note}</p> : null}
			{children}
		</section>
	);
}

function Empty({ children }: { children: ReactNode }) {
	return <p className="text-xs text-stone-500 dark:text-stone-400">{children}</p>;
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
	return (
		<dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-1 text-xs">
			{rows.map(([label, value]) => (
				<div key={label} className="contents">
					<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
					<dd className="min-w-0 wrap-break-word tabular-nums text-stone-900 dark:text-stone-100">{value}</dd>
				</div>
			))}
		</dl>
	);
}

/** "before → after", the after in rose when it got worse. */
function Delta({ before, after, worse, format }: { before: number | null | undefined; after: number | null | undefined; worse: boolean; format: (v: number | null | undefined) => string }) {
	return (
		<span className="tabular-nums">
			<span className="text-stone-500 dark:text-stone-400">{format(before)}</span>
			<span aria-hidden className="px-1 text-stone-400">
				→
			</span>
			<span className={worse ? "font-medium text-rose-700 dark:text-rose-400" : "text-stone-900 dark:text-stone-100"}>{format(after)}</span>
		</span>
	);
}

function NewBadge() {
	return <span className="rounded-sm bg-rose-100 px-1 py-0.5 text-[10px] font-medium text-rose-800 dark:bg-rose-950 dark:text-rose-300">{getMessage().PROBLEM_INV_NEW}</span>;
}

const ROW_BUTTON = "w-full rounded-sm text-left hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand dark:hover:bg-stone-800";

function ChangedTable({ rows, label, showKind, hrefOf }: { rows: ChangedRow[]; label: string; showKind?: boolean; hrefOf?: (row: ChangedRow) => string | null }) {
	const m = getMessage();
	if (!rows.length) return <Empty>{m.PROBLEM_INV_NONE}</Empty>;
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-xs" aria-label={label}>
				<thead>
					<tr className="text-left text-[11px] text-stone-500 dark:text-stone-400">
						<th className="py-1 pr-2 font-medium">{label}</th>
						<th className="py-1 pr-2 font-medium">{m.PROBLEM_INV_COL_CALLS}</th>
						<th className="py-1 pr-2 font-medium">{m.PROBLEM_INV_COL_P95}</th>
						<th className="py-1 font-medium">{m.PROBLEM_INV_COL_ERRORS}</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => (
						<tr key={`${r.kind ?? ""}:${r.target ?? ""}:${r.name}`} className="border-t border-stone-100 align-top dark:border-stone-800">
							<td className="max-w-[16rem] py-1 pr-2">
								{/* SHIELD: drill-down (E10) — the row's traces over the degraded window. */}
								{hrefOf?.(r) ? (
									<Link href={hrefOf(r)!} className="wrap-break-word font-mono text-sky-700 hover:underline dark:text-sky-400">
										{r.name || "—"}
									</Link>
								) : (
									<span className="wrap-break-word font-mono text-stone-900 dark:text-stone-100">{r.name || "—"}</span>
								)}
								{showKind && r.kind ? (
									<span className="block text-[11px] text-stone-500">
										{m.PROBLEM_INV_DEP_KIND[r.kind]}
										{r.target && r.target !== r.name ? ` · ${r.target}` : ""}
									</span>
								) : null}
								{r.isNew ? <NewBadge /> : null}
							</td>
							<td className="py-1 pr-2 tabular-nums">
								<Delta before={r.before?.calls} after={r.after?.calls} worse={false} format={(v) => (v == null ? "0" : fmtCount(v))} />
							</td>
							<td className="py-1 pr-2">
								<Delta before={r.before?.p95} after={r.after?.p95} worse={(r.p95Delta ?? 0) > 20} format={fmtMs} />
							</td>
							<td className="py-1">
								<Delta before={r.before?.errorRate} after={r.after?.errorRate} worse={r.errorRateDelta >= 0.01} format={(v) => fmtPct(v ?? 0, 1)} />
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function TraceList({ title, traces, onOpen }: { title: string; traces: TraceRef[]; onOpen: (t: TraceRef) => void }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-1">
			<h4 className="text-[11px] font-medium text-stone-600 dark:text-stone-300">{title}</h4>
			{traces.length ? (
				<ul className="flex flex-col gap-0.5 text-xs">
					{traces.map((t) => (
						<li key={`${t.traceId}:${t.spanId}`}>
							<button type="button" className={`${ROW_BUTTON} flex flex-wrap justify-between gap-2 px-1 py-0.5`} onClick={() => onOpen(t)} aria-label={m.PROBLEM_INV_OPEN_TRACE(t.operation || t.spanId)}>
								<span className="min-w-0 truncate font-mono text-sky-700 dark:text-sky-400">{t.operation || t.spanId}</span>
								<span className="shrink-0 tabular-nums text-stone-500">
									{fmtMs(t.ms)}
									{t.error ? ` · ${m.PROBLEM_INV_FAILED}` : ""} · {clock(t.at)}
								</span>
							</button>
						</li>
					))}
				</ul>
			) : (
				<Empty>{m.PROBLEM_INV_NO_TRACES}</Empty>
			)}
		</div>
	);
}

function Traces({ traces, onOpen }: { traces: { slowest: TraceRef[]; failing: TraceRef[] }; onOpen: (t: TraceRef) => void }) {
	const m = getMessage();
	return (
		<div className="grid gap-3 sm:grid-cols-2">
			<TraceList title={m.PROBLEM_INV_SLOWEST} traces={traces.slowest} onOpen={onOpen} />
			<TraceList title={m.PROBLEM_INV_FAILING} traces={traces.failing} onOpen={onOpen} />
		</div>
	);
}

function Logs({ logs, partial, onOpen }: { logs: LogRow[]; partial: string[]; onOpen: (row: LogRow) => void }) {
	const m = getMessage();
	if (partial.includes("logs_denied")) return <Empty>{m.PROBLEM_INV_LOGS_DENIED}</Empty>;
	if (!logs.length) return <Empty>{m.PROBLEM_INV_NO_LOGS}</Empty>;
	return (
		<ul className="flex flex-col gap-0.5 text-xs">
			{logs.map((row, i) => (
				<li key={`${row.Timestamp}:${i}`}>
					<button type="button" className={`${ROW_BUTTON} flex gap-2 px-1 py-0.5`} onClick={() => onOpen(row)} aria-label={m.PROBLEM_INV_OPEN_LOG(row.SeverityText || "", row.Timestamp)}>
						<span className="shrink-0 font-medium uppercase text-amber-700 dark:text-amber-400">{row.SeverityText || "—"}</span>
						<span className="min-w-0 truncate font-mono text-stone-800 dark:text-stone-200">{row.Body}</span>
					</button>
				</li>
			))}
		</ul>
	);
}

function Patterns({ patterns, service }: { patterns: PatternChange[]; service?: string | null }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	if (!patterns.length) return <Empty>{m.PROBLEM_INV_NO_PATTERNS}</Empty>;
	return (
		<ul className="flex flex-col gap-1 text-xs">
			{patterns.map((p) => (
				<li key={`${p.level}:${p.template}`} className="flex flex-wrap items-start justify-between gap-2">
					<span className="min-w-0 wrap-break-word font-mono text-stone-800 dark:text-stone-200">
						<span className="mr-1 font-sans font-medium uppercase text-amber-700 dark:text-amber-400">{p.level}</span>
						{/* SHIELD: drill-down (E10) — the log lines like this pattern. */}
						{inWorkspace(patternLogsHref(templateSearchText(p.template), service)) ? (
							<Link href={inWorkspace(patternLogsHref(templateSearchText(p.template), service))!} className="hover:underline">
								{p.template}
							</Link>
						) : (
							p.template
						)}
						{p.isNew ? <span className="ml-1"><NewBadge /></span> : null}
					</span>
					<Delta before={p.before} after={p.after} worse={p.after > p.before} format={(v) => fmtCount(v ?? 0)} />
				</li>
			))}
		</ul>
	);
}

/** One likely cause as a sentence, from its evidence. */
export function causeLine(c: LikelyCause): string {
	const m = getMessage();
	switch (c.kind) {
		case "change":
			return m.PROBLEM_INV_CAUSE_CHANGE(m.PROBLEM_CHANGE_KINDS[c.change.kind] ?? c.change.kind, c.change.label, c.change.minutesBefore, c.change.sameEntity);
		case "dependency":
			return m.PROBLEM_INV_CAUSE_DEPENDENCY(c.row.target || c.row.name, c.row.name !== c.row.target ? c.row.name : "", fmtMs(c.row.before?.p95), fmtMs(c.row.after?.p95), fmtPct(c.row.before?.errorRate ?? 0, 1), fmtPct(c.row.after?.errorRate ?? 0, 1));
		case "endpoint":
			return m.PROBLEM_INV_CAUSE_ENDPOINT(c.row.name, fmtMs(c.row.before?.p95), fmtMs(c.row.after?.p95), fmtPct(c.row.before?.errorRate ?? 0, 1), fmtPct(c.row.after?.errorRate ?? 0, 1));
		case "new_error":
			return m.PROBLEM_INV_CAUSE_NEW_ERROR(c.error.type || m.PROBLEM_INV_ERROR, c.error.operation, c.error.after, fmtPct(c.share, 0));
		case "traffic":
			return m.PROBLEM_INV_CAUSE_TRAFFIC(c.before, c.after, c.factor);
		case "infra":
			return m.PROBLEM_INV_CAUSE_INFRA(c.entity, m.PROBLEM_INV_INFRA_METRIC[c.metric], fmtPct(c.value, 0));
		case "restart":
			return m.PROBLEM_INV_CAUSE_RESTART(c.newInstances, c.goneInstances);
		case "log_pattern":
			return m.PROBLEM_INV_CAUSE_LOG(c.pattern.level, c.pattern.template, c.pattern.after);
	}
}

function Why({ inv, problem, jump }: { inv: RootInvestigation; problem: ProblemDetailView; jump: (s: InvestigationSection) => void }) {
	const m = getMessage();
	const [rex, setRex] = useState<{ busy?: boolean; text?: string; refused?: string; failed?: boolean } | null>(null);
	const ask = async () => {
		setRex({ busy: true });
		try {
			const res = await fetch(investigationUrl(problem.id, "root"), { method: "POST", headers: { ...getRequestHeaders(), "Content-Type": "application/json" }, body: "{}" });
			const json = await res.json().catch(() => ({}));
			if (!res.ok || json?.err) throw new Error("failed");
			const r = json.data as { status: string; text?: string; reason?: string };
			setRex(r.status === "ok" ? { text: r.text } : r.status === "refused" ? { refused: m.PROBLEM_REX_REFUSED[r.reason ?? ""] ?? m.PROBLEM_REX_FAILED } : { failed: true });
		} catch {
			setRex({ failed: true });
		}
	};
	return (
		<Section id="why" title={m.PROBLEM_INV_WHY} note={m.PROBLEM_INV_WHY_NOTE}>
			{inv.causes.length ? (
				<ol className="flex flex-col gap-1.5 text-xs" data-testid="likely-causes">
					{inv.causes.map((c, i) => (
						<li key={i} className="flex items-start gap-2">
							<span className="mt-0.5 shrink-0 rounded-sm bg-stone-100 px-1 text-[10px] font-semibold tabular-nums text-stone-600 dark:bg-stone-800 dark:text-stone-300">{i + 1}</span>
							<span className="min-w-0 flex-1">
								<span className="text-stone-900 dark:text-stone-100">{causeLine(c)}</span>
								<span className="ml-1 text-[11px] text-stone-500">· {m.PROBLEM_INV_STRENGTH(c.strength)}</span>{" "}
								<button type="button" className="text-[11px] text-sky-700 hover:underline dark:text-sky-400" onClick={() => jump(c.section)}>
									{m.PROBLEM_INV_SEE_EVIDENCE}
								</button>
							</span>
						</li>
					))}
				</ol>
			) : (
				<Empty>{m.PROBLEM_INV_NO_CAUSES}</Empty>
			)}
			<div className="flex flex-col gap-1 rounded-md bg-stone-50 p-2 dark:bg-stone-900">
				<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.PROBLEM_INV_REX_NOTE}</p>
				{rex?.text ? <div className="whitespace-pre-wrap text-xs text-stone-800 dark:text-stone-200">{rex.text}</div> : null}
				{rex?.refused ? <p className="text-xs text-amber-700 dark:text-amber-400">{rex.refused}</p> : null}
				{rex?.failed ? <p className="text-xs text-rose-700 dark:text-rose-400">{m.PROBLEM_INV_REX_FAILED}</p> : null}
				{problem.canManage ? (
					<div>
						<Button size="sm" variant="outline" disabled={!!rex?.busy} onClick={ask}>
							{rex?.busy ? m.PROBLEM_REX_WORKING : m.PROBLEM_INV_REX_ASK}
						</Button>
					</div>
				) : null}
			</div>
		</Section>
	);
}

function CostSection({ service, from, to }: { service: string; from: number; to: number }) {
	const m = getMessage();
	const url = `${ENTITY_COST_API.engineering}?${entityCostQuery({ kind: "service", ids: [service], from: new Date(from).toISOString(), to: new Date(to).toISOString() })}`;
	const { state, report } = useEntityCosts(url);
	const cost = report?.costs[service];
	return (
		<Section id="cost" title={m.PROBLEM_INV_COST} note={m.PROBLEM_INV_COST_NOTE}>
			{state === "loading" ? <Empty>{m.PROBLEM_INV_LOADING}</Empty> : null}
			{state === "denied" ? <Empty>{m.PROBLEM_INV_COST_DENIED}</Empty> : null}
			{state === "error" ? <Empty>{m.PROBLEM_INV_COST_FAILED}</Empty> : null}
			{state === "ok" ? cost ? <CostChip cost={cost} window={report?.window} /> : <Empty>{m.PROBLEM_INV_COST_NONE}</Empty> : null}
		</Section>
	);
}

function RootView({ inv, problem, onTrace, onLog }: { inv: RootInvestigation; problem: ProblemDetailView; onTrace: (t: TraceRef) => void; onLog: (r: LogRow) => void }) {
	const m = getMessage();
	const jump = (s: InvestigationSection) => {
		const el = document.getElementById(`inv-${s}-title`);
		el?.scrollIntoView?.({ block: "start" });
		el?.focus({ preventScroll: true });
	};
	const { baseline, degraded } = inv.windows;
	const inWorkspace = useWorkspaceHref();
	const red = inv.red;
	const charts = inv.charts;
	const missing = (key: string) => (inv.partial.includes(key) ? m.PROBLEM_INV_PART_FAILED : undefined);
	return (
		<div className="flex flex-col gap-4">
			<p className="text-xs text-stone-600 dark:text-stone-300">{m.PROBLEM_INV_WINDOWS(time(baseline.from), clock(baseline.to), clock(degraded.to))}</p>
			{inv.windows.truncated ? <p className="text-[11px] text-amber-700 dark:text-amber-400">{m.PROBLEM_INV_TRUNCATED}</p> : null}
			<nav aria-label={m.PROBLEM_INV_SECTIONS} className="flex flex-wrap gap-1">
				{(["why", "red", "changes", "endpoints", "dependencies", "errors", "logs", "infra", "cost", "traces"] as const)
					.filter((s) => inv.service || ["why", "changes", "dependencies"].includes(s))
					.map((s) => (
						<button key={s} type="button" onClick={() => jump(s)} className="rounded-full border border-stone-200 px-2 py-0.5 text-[11px] text-stone-600 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800">
							{m.PROBLEM_INV_SECTION_LABELS[s]}
						</button>
					))}
			</nav>
			<Why inv={inv} problem={problem} jump={jump} />
			{inv.service ? (
				<Section id="red" title={m.PROBLEM_INV_RED} note={missing("totals") ?? m.PROBLEM_INV_RED_NOTE}>
					{red ? (
						<dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-3" data-testid="red-deltas">
							{(
								[
									[m.PROBLEM_INV_RED_RATE, red.before.perMinute, red.after.perMinute, false, (v: number | null | undefined) => (v == null ? "—" : m.PROBLEM_INV_PER_MIN(v))],
									[m.PROBLEM_INV_RED_ERRORS, red.before.errorRate, red.after.errorRate, red.after.errorRate - red.before.errorRate >= 0.01, (v: number | null | undefined) => fmtPct(v, 2)],
									[m.PROBLEM_INV_RED_P50, red.before.p50, red.after.p50, (red.after.p50 ?? 0) > (red.before.p50 ?? 0) * 1.2, fmtMs],
									[m.PROBLEM_INV_RED_P95, red.before.p95, red.after.p95, (red.after.p95 ?? 0) > (red.before.p95 ?? 0) * 1.2, fmtMs],
									[m.PROBLEM_INV_RED_P99, red.before.p99, red.after.p99, (red.after.p99 ?? 0) > (red.before.p99 ?? 0) * 1.2, fmtMs],
									[m.PROBLEM_INV_RED_REQUESTS, red.before.requests, red.after.requests, false, (v: number | null | undefined) => fmtCount(v ?? 0)],
								] as const
							).map(([label, before, after, worse, format]) => (
								<div key={label} className="rounded-md border border-stone-200 p-2 dark:border-stone-800">
									<dt className="text-[11px] text-stone-500 dark:text-stone-400">{label}</dt>
									<dd>
										<Delta before={before} after={after} worse={worse} format={format} />
									</dd>
								</div>
							))}
						</dl>
					) : (
						<Empty>{m.PROBLEM_INV_NO_REQUESTS}</Empty>
					)}
					{charts ? (
						<div className="grid gap-2 sm:grid-cols-3">
							{(
								[
									[m.PROBLEM_INV_RED_RATE, charts.requests, (v: number) => m.PROBLEM_INV_PER_MIN(v)],
									[m.PROBLEM_INV_RED_ERRORS, charts.errorRate, (v: number) => fmtPct(v, 1)],
									[m.PROBLEM_INV_RED_P95, charts.p95, (v: number) => fmtMs(v)],
								] as const
							).map(([label, s, format]) => (
								<figure key={label} className="flex flex-col gap-0.5">
									<figcaption className="text-[11px] text-stone-500 dark:text-stone-400">{label}</figcaption>
									<InvestigationChart
										points={s.points}
										band={s.band}
										markAt={degraded.from}
										from={baseline.from}
										to={degraded.to}
										label={m.PROBLEM_INV_CHART_LABEL(label, s.band ? format(s.band.expected) : "—", s.points.length ? format(s.points[s.points.length - 1].value) : "—")}
									/>
								</figure>
							))}
						</div>
					) : null}
					<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.PROBLEM_INV_CHART_LEGEND}</p>
				</Section>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.PROBLEM_INV_NOT_SERVICE(inv.label)}</p>
			)}
			<Section id="changes" title={m.PROBLEM_INV_CHANGES} note={missing("changes") ?? m.PROBLEM_INV_CHANGES_NOTE}>
				{inv.changes.length ? (
					<ul className="flex flex-col gap-1 text-xs" data-testid="inv-changes">
						{inv.changes.map((c) => (
							<li key={`${c.kind}:${c.label}:${c.at}`} className="flex flex-wrap justify-between gap-2">
								<span className="min-w-0 wrap-break-word">
									<span className="mr-1 rounded-sm bg-stone-100 px-1 text-[10px] font-medium text-stone-700 dark:bg-stone-800 dark:text-stone-300">{m.PROBLEM_CHANGE_KINDS[c.kind] ?? c.kind}</span>
									<span className="font-mono">{c.label}</span>
									{c.sameEntity ? <span className="ml-1 text-[11px] text-stone-500">· {m.PROBLEM_INV_SAME_SERVICE}</span> : null}
								</span>
								<span className="shrink-0 tabular-nums text-stone-500">{m.PROBLEM_INV_MINUTES_FROM_START(c.minutesBefore)}</span>
							</li>
						))}
					</ul>
				) : (
					<Empty>{m.PROBLEM_INV_NO_CHANGES}</Empty>
				)}
			</Section>
			{inv.service ? (
				<Section id="endpoints" title={m.PROBLEM_INV_ENDPOINTS} note={missing("endpoints")}>
					<ChangedTable rows={inv.endpoints} label={m.PROBLEM_INV_COL_ENDPOINT} hrefOf={(r) => (r.name ? inWorkspace(serviceTracesWindowHref(inv.service!, { start: degraded.from, end: degraded.to }, r.name)) : null)} />
				</Section>
			) : null}
			<Section id="dependencies" title={inv.service ? m.PROBLEM_INV_DEPENDENCIES : m.PROBLEM_INV_CALLERS} note={missing("dependencies") ?? m.PROBLEM_INV_DEPENDENCIES_NOTE}>
				<ChangedTable
					rows={inv.dependencies}
					label={inv.service ? m.PROBLEM_INV_COL_DEPENDENCY : m.PROBLEM_INV_COL_CALLER}
					showKind={!!inv.service}
					hrefOf={(r) => (inv.service ? inWorkspace(serviceTracesWindowHref(inv.service, { start: degraded.from, end: degraded.to }, r.name)) : r.name ? inWorkspace(serviceTracesWindowHref(r.name, { start: degraded.from, end: degraded.to })) : null)}
				/>
			</Section>
			{inv.service ? (
				<>
					<Section id="errors" title={m.PROBLEM_INV_ERRORS} note={missing("errors")}>
						{inv.errors.length ? (
							<ul className="flex flex-col gap-1 text-xs" data-testid="inv-errors">
								{inv.errors.map((e) => (
									<li key={`${e.operation}:${e.type}`}>
										<button
											type="button"
											className={`${ROW_BUTTON} flex flex-wrap justify-between gap-2 px-1 py-0.5`}
											disabled={!e.spanId}
											onClick={() => e.spanId && onTrace({ traceId: e.traceId, spanId: e.spanId, operation: e.operation, ms: 0, error: true, at: 0 })}
										>
											<span className="min-w-0 wrap-break-word">
												<span className="font-medium text-stone-900 dark:text-stone-100">{e.type || m.PROBLEM_INV_ERROR}</span>
												<span className="text-stone-500"> · {e.operation || "—"}</span> {e.isNew ? <NewBadge /> : null}
											</span>
											<Delta before={e.before} after={e.after} worse={e.after > e.before} format={(v) => fmtCount(v ?? 0)} />
										</button>
									</li>
								))}
							</ul>
						) : (
							<Empty>{m.PROBLEM_INV_NO_ERRORS}</Empty>
						)}
					</Section>
					<Section id="logs" title={m.PROBLEM_INV_LOGS} note={missing("patterns") ?? m.PROBLEM_INV_PATTERNS_NOTE}>
						{inv.partial.includes("logs_denied") ? null : <Patterns patterns={inv.patterns} service={inv.service} />}
						<h4 className="text-[11px] font-medium text-stone-600 dark:text-stone-300">{m.PROBLEM_INV_RECENT_LOGS}</h4>
						<Logs logs={inv.logs} partial={inv.partial} onOpen={onLog} />
					</Section>
					<Section id="infra" title={m.PROBLEM_INV_INFRA} note={missing("infra")}>
						<p className="text-xs text-stone-600 dark:text-stone-300">{m.PROBLEM_INV_INSTANCES(inv.infra.instancesBefore, inv.infra.instancesAfter, inv.infra.newInstances, inv.infra.goneInstances)}</p>
						{inv.infra.places.length ? <p className="wrap-break-word text-[11px] text-stone-500">{m.PROBLEM_INV_PLACES(inv.infra.places.join(", "))}</p> : null}
						{inv.infra.hosts.length ? (
							<Facts rows={inv.infra.hosts.map((h) => [h.entity, m.PROBLEM_INV_HOST_LINE(fmtPct(h.cpu, 0), fmtPct(h.memory, 0))])} />
						) : (
							<Empty>{m.PROBLEM_INV_NO_INFRA}</Empty>
						)}
					</Section>
					<CostSection service={inv.service} from={degraded.from} to={degraded.to} />
					<Section id="traces" title={m.PROBLEM_INV_TRACES} note={missing("traces")}>
						<Traces traces={inv.traces} onOpen={onTrace} />
					</Section>
				</>
			) : null}
		</div>
	);
}

function MetricView({ inv, onTrace, onLog }: { inv: MetricInvestigation; onTrace: (t: TraceRef) => void; onLog: (r: LogRow) => void }) {
	const m = getMessage();
	const ownPage = useOwnPage();
	const link = inv.link ? ownPage(inv.link) : null;
	const fmt = (v: number | null | undefined) => formatSignalValue(inv.metric, v);
	const name = signalLabel(inv.metric);
	return (
		<div className="flex flex-col gap-4">
			{link ? (
				<div>
					<Button size="sm" variant="outline" asChild>
						<Link href={link}>{m.PROBLEM_INV_OPEN_SIGNAL}</Link>
					</Button>
				</div>
			) : null}
			<Section id="metric" title={name} note={inv.partial.includes("series") ? m.PROBLEM_INV_PART_FAILED : m.PROBLEM_INV_METRIC_NOTE}>
				<dl className="grid grid-cols-3 gap-2 text-xs" data-testid="expected-observed">
					<div className="rounded-md border border-stone-200 p-2 dark:border-stone-800">
						<dt className="text-[11px] text-stone-500">{m.PROBLEM_INV_EXPECTED}</dt>
						<dd className="tabular-nums">{fmt(inv.expected)}</dd>
					</div>
					<div className="rounded-md border border-stone-200 p-2 dark:border-stone-800">
						<dt className="text-[11px] text-stone-500">{m.PROBLEM_INV_OBSERVED}</dt>
						<dd className="font-medium tabular-nums text-rose-700 dark:text-rose-400">{fmt(inv.observed)}</dd>
					</div>
					<div className="rounded-md border border-stone-200 p-2 dark:border-stone-800">
						<dt className="text-[11px] text-stone-500">{m.PROBLEM_INV_THRESHOLD}</dt>
						<dd className="tabular-nums">{fmt(inv.threshold)}</dd>
					</div>
				</dl>
				{inv.series.points.length ? (
					<InvestigationChart
						points={inv.series.points}
						band={inv.series.band}
						threshold={inv.threshold}
						markAt={inv.windows.spike.from}
						from={inv.windows.chart.from}
						to={inv.windows.chart.to}
						label={m.PROBLEM_INV_CHART_LABEL(name, fmt(inv.expected), fmt(inv.observed))}
					/>
				) : (
					<Empty>{m.PROBLEM_INV_NO_SERIES}</Empty>
				)}
				<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.PROBLEM_INV_SPIKE_LEGEND(time(inv.windows.chart.from), clock(inv.windows.chart.to), clock(inv.windows.spike.from))}</p>
			</Section>
			{inv.endpoints.length || !inv.patterns.length ? (
				<Section id="endpoints" title={m.PROBLEM_INV_CONTRIBUTORS} note={inv.partial.includes("endpoints") ? m.PROBLEM_INV_PART_FAILED : m.PROBLEM_INV_CONTRIBUTORS_NOTE}>
					<ChangedTable rows={inv.endpoints} label={m.PROBLEM_INV_COL_ENDPOINT} />
				</Section>
			) : null}
			{inv.patterns.length ? (
				<Section id="logs" title={m.PROBLEM_INV_PATTERNS}>
					<Patterns patterns={inv.patterns} service={inv.service} />
				</Section>
			) : null}
			<Section id="traces" title={m.PROBLEM_INV_TRACES_AT_SPIKE}>
				{inv.service ? <Traces traces={inv.traces} onOpen={onTrace} /> : <Empty>{m.PROBLEM_INV_NO_TRACES}</Empty>}
			</Section>
			<Section id="recent-logs" title={m.PROBLEM_INV_RECENT_LOGS}>
				<Logs logs={inv.logs} partial={inv.partial} onOpen={onLog} />
			</Section>
		</div>
	);
}

function AlertView({ inv, onTrace, onLog }: { inv: AlertInvestigation; onTrace: (t: TraceRef) => void; onLog: (r: LogRow) => void }) {
	const m = getMessage();
	const ownPage = useOwnPage();
	const a = inv.alert;
	const link = a?.link ? ownPage(a.link) : null;
	return (
		<div className="flex flex-col gap-4">
			<Section id="alert" title={m.PROBLEM_INV_ALERT}>
				{a ? (
					<Facts
						rows={[
							[m.PROBLEM_INV_RULE, a.rule ? `${a.rule.name} · ${a.rule.type}` : m.PROBLEM_INV_NO_RULE],
							...(a.rule?.condition.length ? ([[m.PROBLEM_INV_CONDITION, a.rule.condition.map((c) => `${c.key}: ${c.value}`).join(" · ")]] as [string, ReactNode][]) : []),
							[m.PROBLEM_INV_KIND, a.kind],
							[m.PROBLEM_INV_VALUE, a.value != null ? a.value.toLocaleString() : "—"],
							[m.PROBLEM_INV_STATUS, a.status],
							[m.PROBLEM_INV_FIRING, m.PROBLEM_INV_FIRING_WINDOW(time(a.firedAt), a.resolvedAt ? time(a.resolvedAt) : null, time(a.lastSeenAt))],
							[m.PROBLEM_INV_OCCURRENCES, fmtCount(a.occurrences)],
							...(inv.service ? ([[m.PROBLEM_INV_SERVICE, inv.service]] as [string, ReactNode][]) : []),
							...a.attributes.map((x) => [x.key, x.value] as [string, ReactNode]),
						]}
					/>
				) : (
					<Empty>{m.PROBLEM_INV_ALERT_GONE}</Empty>
				)}
				{link ? (
					<div>
						<Button size="sm" variant="outline" asChild>
							<Link href={link}>{m.PROBLEM_INV_OPEN_ALERT}</Link>
						</Button>
					</div>
				) : null}
			</Section>
			<Section id="traces" title={m.PROBLEM_INV_RELATED_TRACES} note={m.PROBLEM_INV_RELATED_NOTE}>
				{inv.service ? <Traces traces={inv.traces} onOpen={onTrace} /> : <Empty>{m.PROBLEM_INV_NO_TRACES}</Empty>}
			</Section>
			<Section id="recent-logs" title={m.PROBLEM_INV_RELATED_LOGS}>
				<Logs logs={inv.logs} partial={inv.partial} onOpen={onLog} />
			</Section>
		</div>
	);
}

function ElsewhereView({ inv }: { inv: OwnedElsewhere }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-3" data-testid="owned-elsewhere">
			<p className="rounded-md bg-stone-50 p-2 text-xs text-stone-600 dark:bg-stone-900 dark:text-stone-300">{m.PROBLEM_INV_ELSEWHERE_NOTE}</p>
			<Facts
				rows={[
					[m.PROBLEM_INV_SEEN, inv.signal.title],
					[m.PROBLEM_INV_WHEN, m.PROBLEM_INV_SEEN_WINDOW(time(inv.firstSeen), time(inv.lastSeen))],
					[m.PROBLEM_INV_COUNT, fmtCount(inv.count)],
					[m.PROBLEM_INV_SERVICE, inv.service ?? node(inv.signal.node)],
				]}
			/>
		</div>
	);
}

function SignalView({ inv, onTrace }: { inv: SignalInvestigation; onTrace: (t: TraceRef) => void }) {
	const m = getMessage();
	const ownPage = useOwnPage();
	const link = inv.link ? ownPage(inv.link) : null;
	return (
		<div className="flex flex-col gap-4">
			<Facts
				rows={[
					[m.PROBLEM_INV_SEEN, inv.signal.title],
					[m.PROBLEM_INV_WHEN, m.PROBLEM_INV_SEEN_WINDOW(time(inv.signal.startedAt), time(inv.signal.lastAt || inv.signal.startedAt))],
					[m.PROBLEM_INV_SERVICE, node(inv.signal.node)],
					...(inv.signal.value != null ? ([[m.PROBLEM_INV_VALUE, inv.signal.value.toLocaleString()]] as [string, ReactNode][]) : []),
				]}
			/>
			{link ? (
				<div>
					<Button size="sm" variant="outline" asChild>
						<Link href={link}>{m.PROBLEM_INV_OPEN_SIGNAL}</Link>
					</Button>
				</div>
			) : null}
			{inv.service ? (
				<Section id="traces" title={m.PROBLEM_INV_RELATED_TRACES}>
					<Traces traces={inv.traces} onOpen={onTrace} />
				</Section>
			) : null}
		</div>
	);
}

function RecordTabs({ tabs }: { tabs: DetailPanelTab[] }) {
	return (
		<Tabs defaultValue={tabs[0]?.id} className="flex flex-col">
			<TabsList className="w-fit">
				{tabs.map((t) => (
					<TabsTrigger key={t.id} value={t.id} className="text-xs">
						{t.label}
					</TabsTrigger>
				))}
			</TabsList>
			{tabs.map((t) => (
				<TabsContent key={t.id} value={t.id}>
					{t.content}
				</TabsContent>
			))}
		</Tabs>
	);
}

function TraceRecord({ refOf }: { refOf: TraceRef }) {
	const m = getMessage();
	const ownPage = useOwnPage();
	const state = useSpanRecord(refOf.spanId, refOf.traceId);
	const full = traceRecordHref(refOf.spanId, refOf.traceId);
	const href = full ? ownPage(full) : null;
	return (
		<div className="flex flex-col gap-2" data-testid="inv-trace">
			{href ? (
				<div>
					<Button size="sm" variant="outline" asChild>
						<Link href={href}>{m.DETAIL_PANEL_OPEN_FULL}</Link>
					</Button>
				</div>
			) : null}
			{state.status === "loading" || state.status === "idle" ? <Empty>{m.DETAIL_PANEL_TRACE_LOADING}</Empty> : null}
			{state.status === "error" ? (
				<p role="alert" className="text-xs text-rose-700 dark:text-rose-300">
					{m.DETAIL_PANEL_TRACE_FAILED}
				</p>
			) : null}
			{state.status === "ready" && state.record ? <RecordTabs tabs={spanPanelTabs(state.record)} /> : null}
		</div>
	);
}

const SIGNAL_TITLE = (s: Pick<SignalFacts, "type" | "node" | "title">) => `${getMessage().PROBLEM_SIGNAL_TYPES[s.type] ?? s.type} · ${node(s.node)} · ${s.title}`;

function titleOf(problem: ProblemDetailView, event: string, inv: Investigation | null): string {
	const m = getMessage();
	if (event === "root") return m.PROBLEM_INV_ROOT_TITLE(problem.rootCause?.label ?? problem.rootLabel);
	if (inv && inv.kind !== "root") return SIGNAL_TITLE(inv.signal);
	const parsed = parseEventId(event);
	const s = parsed?.kind === "signal" ? problem.signals.find((x) => x.type === parsed.type && x.sourceId === parsed.sourceId) : null;
	return s ? SIGNAL_TITLE(s) : m.PROBLEM_INV_TITLE;
}

export default function InvestigationPanel({ problem, event, section, onClose }: { problem: ProblemDetailView; event: string; section?: InvestigationSection | null; onClose: () => void }) {
	const m = getMessage();
	const { data, error, loading, retry } = useApm<Investigation>(investigationUrl(problem.id, event));
	const [drill, setDrill] = useState<Drill | null>(null);
	useEffect(() => setDrill(null), [event]);
	// Open at the section a link named (the root card's recent change or top errors).
	useEffect(() => {
		if (!data || !section || drill) return;
		const el = document.getElementById(`inv-${section}-title`);
		el?.scrollIntoView?.({ block: "start" });
		el?.focus({ preventScroll: true });
	}, [data, section, drill]);
	const title = useMemo(() => titleOf(problem, event, data), [problem, event, data]);
	const onTrace = (ref: TraceRef) => setDrill({ kind: "trace", ref });
	const onLog = (row: LogRow) => setDrill({ kind: "log", row });

	return (
		<Sheet open onOpenChange={(open) => (open ? undefined : onClose())}>
			<SheetContent side="right" displayClose={false} className="flex w-full flex-col gap-0 p-0 sm:max-w-3xl" data-testid="investigation-panel">
				<header className="flex shrink-0 items-start justify-between gap-2 border-b border-stone-200 px-4 py-3 dark:border-stone-800">
					<div className="min-w-0">
						{drill ? (
							<button type="button" onClick={() => setDrill(null)} className="mb-1 inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">
								<ArrowLeft className="h-3 w-3" aria-hidden /> {m.PROBLEM_INV_BACK}
							</button>
						) : null}
						<SheetTitle className="wrap-break-word text-sm font-semibold text-stone-950 dark:text-stone-50">
							{drill ? (drill.kind === "trace" ? m.PROBLEM_INV_TRACE_TITLE(drill.ref.operation || drill.ref.spanId) : m.PROBLEM_INV_LOG_TITLE(drill.row.SeverityText || "", drill.row.Timestamp)) : title}
						</SheetTitle>
						<SheetDescription className="text-xs text-stone-500 dark:text-stone-400">{event === "root" ? m.PROBLEM_INV_ROOT_SUBTITLE : m.PROBLEM_INV_SIGNAL_SUBTITLE}</SheetDescription>
					</div>
					<Button type="button" variant="outline" size="sm" className="h-7 w-7 shrink-0 p-0" onClick={onClose} aria-label={m.PROBLEM_INV_CLOSE} title={m.PROBLEM_INV_CLOSE}>
						<X className="h-4 w-4" aria-hidden />
					</Button>
				</header>
				<div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
					{drill?.kind === "trace" ? <TraceRecord refOf={drill.ref} /> : null}
					{drill?.kind === "log" ? (
						<div data-testid="inv-log">
							<RecordTabs tabs={logPanelTabs(drill.row)} />
						</div>
					) : null}
					{!drill && error ? (
						<div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-rose-200 p-3 text-sm text-rose-700 dark:border-rose-900 dark:text-rose-300">
							<span>{error}</span>
							<Button size="sm" variant="outline" onClick={retry}>
								{m.PROBLEMS_RETRY}
							</Button>
						</div>
					) : null}
					{!drill && !error && (loading || !data) ? (
						<p role="status" className="flex items-center gap-2 text-sm text-stone-500">
							<Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {m.PROBLEM_INV_LOADING}
						</p>
					) : null}
					{!error && !loading && data ? (
						// Kept mounted under a trace or log, so Rex's answer and the scroll stay.
						<div className={drill ? "hidden" : ""}>
							{data.kind === "root" ? <RootView inv={data} problem={problem} onTrace={onTrace} onLog={onLog} /> : null}
							{data.kind === "metric" ? <MetricView inv={data} onTrace={onTrace} onLog={onLog} /> : null}
							{data.kind === "alert" ? <AlertView inv={data} onTrace={onTrace} onLog={onLog} /> : null}
							{data.kind === "elsewhere" ? <ElsewhereView inv={data} /> : null}
							{data.kind === "signal" ? <SignalView inv={data} onTrace={onTrace} /> : null}
						</div>
					) : null}
				</div>
			</SheetContent>
		</Sheet>
	);
}
