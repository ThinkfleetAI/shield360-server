"use client";

/**
 * SHIELD: Compliance → Policies, the violations.
 *
 * Every time a sequence policy held — live in a coding agent's hooks or the
 * MCP gateway, or afterwards in the scan of traces — with what was done, and
 * a timeline of the events that made up the sequence. Each event shows its
 * classification and a masked summary (only the tool's name below full
 * content capture); arguments, results and prompts never reach Shield360.
 */

import { useNarrowToBucket } from "@/components/charts/narrow-bucket";
import { useCallback, useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Check, ChevronDown, ChevronRight, Copy, ExternalLink, MessageSquare, ShieldCheck, Wrench } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { clientLabel } from "@/components/(playground)/compliance/labels";
import { Failed, Forbidden, Loading, SELECT_CLASSES, SeverityBadge, useScopeKey } from "@/components/(playground)/alerts/parts";
import EntityLink from "@/components/(playground)/collector/entity-link";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { MatchedEvent, ViolationRow, ViolationsReport } from "@/lib/platform/sequence-policies/violations";
import type { ViolationStep } from "@/lib/platform/sequence-policies/steps";
import { argumentParts, RECORDED_BODY_CHARS, resultParts, type StepPart } from "@/lib/platform/sequence-policies/step-body";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import { PoliciesApiError, policiesApi, type Load } from "./sequence-policies";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { cn } from "@/lib/utils";

const SERIES = { blocked: "#dc2626", warned: "#a8a29e" };

type Filters = { action: string; origin: string; policyId: string; severity: string };
const NO_FILTERS: Filters = { action: "", origin: "", policyId: "", severity: "" };

function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
	const m = getMessage();
	return (
		<select aria-label={label} className={cn(SELECT_CLASSES, "h-8 w-44 text-xs")} value={value} onChange={(e) => onChange(e.target.value)}>
			<option value="">{m.SEQUENCE_FILTER_ALL(label)}</option>
			{options.map((o) => (
				<option key={o.value} value={o.value}>
					{o.label}
				</option>
			))}
		</select>
	);
}

function Outcome({ row }: { row: Pick<ViolationRow, "action" | "mode"> }) {
	const m = getMessage();
	const blocked = row.action === "block";
	return (
		<span className="inline-flex flex-col gap-0.5">
			<span
				className={`inline-flex w-fit rounded px-1.5 py-0.5 text-xs font-medium ${
					blocked ? "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300" : "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300"
				}`}
			>
				{blocked ? m.SEQUENCE_ACTION_BLOCK : m.SEQUENCE_ACTION_WARN}
			</span>
			{!blocked && row.mode === "block" ? <span className="text-[11px] text-amber-700 dark:text-amber-400">{m.SEQUENCE_UNENFORCED_BADGE}</span> : null}
		</span>
	);
}

const originLabel = (origin: string) => getMessage().SEQUENCE_ORIGIN_LABELS[origin] || origin;
const whereLabel = (r: ViolationRow) => (r.origin === "gateway" || r.client === "mcp-gateway" ? getMessage().SEQUENCE_ORIGIN_LABELS.gateway : clientLabel(r.client));

function Who({ row }: { row: ViolationRow }) {
	return (
		<>
			{row.agentName ? <span>{row.agentName}</span> : <EntityLink kind="person" name={row.userName} isolate />}
			{row.hostName ? (
				<div className="text-xs">
					<EntityLink kind="computer" name={row.hostName} isolate />
				</div>
			) : null}
		</>
	);
}

function CopyText({ text }: { text: string }) {
	const m = getMessage();
	const [copied, setCopied] = useState(false);
	return (
		<button
			type="button"
			className="inline-flex items-center gap-1 text-[11px] text-stone-500 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-100"
			onClick={() => {
				navigator.clipboard
					?.writeText(text)
					.then(() => {
						setCopied(true);
						setTimeout(() => setCopied(false), 1500);
					})
					.catch(() => undefined);
			}}
		>
			{copied ? <Check className="h-3 w-3" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
			{copied ? m.SEQUENCE_STEP_COPIED : m.SEQUENCE_STEP_COPY}
		</button>
	);
}

function partLabel(kind: StepPart["kind"]): string {
	const m = getMessage();
	if (kind === "command") return m.SEQUENCE_STEP_COMMAND;
	if (kind === "errors") return m.SEQUENCE_STEP_ERRORS;
	return kind === "output" ? m.SEQUENCE_STEP_OUTPUT : m.SEQUENCE_STEP_ARGUMENTS;
}

// SHIELD: a step's full call, read from its tool span — what a security
// reviewer needs beyond the one-line summary.
function StepCall({ step }: { step: ViolationStep }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const parts = [...argumentParts(step.arguments), ...resultParts(step.result)];
	const cut = step.arguments.length >= RECORDED_BODY_CHARS || step.result.length >= RECORDED_BODY_CHARS;
	const traceParams = new URLSearchParams({ traceId: step.traceId, from: "/compliance/policies/violations" });
	return (
		<div className="mt-2 space-y-2">
			{parts.map((p, i) => (
				<div key={`${p.kind}-${i}`}>
					<div className="mb-1 flex items-center justify-between">
						<span className="text-[11px] font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{partLabel(p.kind)}</span>
						<CopyText text={p.text} />
					</div>
					<pre
						className={`max-h-72 overflow-auto whitespace-pre-wrap break-all rounded border p-2 font-mono text-xs ${
							p.kind === "errors"
								? "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200"
								: "border-stone-200 bg-stone-50 text-stone-800 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-200"
						}`}
					>
						{p.text}
					</pre>
				</div>
			))}
			<div className="flex items-center gap-3 text-[11px] text-stone-500 dark:text-stone-400">
				{step.spanId && step.traceId ? (
					<a className="inline-flex items-center gap-1 hover:underline" href={inWorkspace(`/telemetry/traces/${encodeURIComponent(step.spanId)}?${traceParams.toString()}`) ?? ""}>
						<ExternalLink className="h-3 w-3" aria-hidden />
						{m.SEQUENCE_STEP_OPEN_TRACE}
					</a>
				) : null}
				{cut ? <span>{m.SEQUENCE_STEP_CUT}</span> : null}
			</div>
		</div>
	);
}

function Timeline({ events, triggerId, steps }: { events: MatchedEvent[]; triggerId: string; steps: Record<string, ViolationStep> }) {
	const m = getMessage();
	const [open, setOpen] = useState<Record<string, boolean>>({});
	return (
		<ol className="relative space-y-4 border-l border-stone-200 pl-5 dark:border-stone-800">
			{events.map((e) => (
				<li key={e.id} className="relative">
					<span className="absolute left-[-27px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border border-stone-200 bg-white dark:border-stone-700 dark:bg-stone-900">
						{e.type === "Message" ? <MessageSquare className="h-3 w-3 text-sky-600" aria-hidden /> : <Wrench className="h-3 w-3 text-stone-500" aria-hidden />}
					</span>
					<div className="text-xs tabular-nums text-stone-500 dark:text-stone-400">{e.ts ? formatDateTime(new Date(e.ts).toISOString()) : ""}</div>
					<div className="text-sm font-medium text-stone-900 dark:text-stone-100">
						{e.type === "Message" ? m.SEQUENCE_DETAIL_USER_TURN : e.tool}
						{e.category ? <span className="ml-2 text-xs font-normal text-stone-500 dark:text-stone-400">{e.category}</span> : null}
						{e.id === triggerId ? <span className="ml-2 rounded-sm bg-amber-50 px-1.5 py-0.5 text-[11px] font-normal text-amber-800 dark:bg-amber-950/50 dark:text-amber-300">{m.SEQUENCE_DETAIL_TRIGGER}</span> : null}
					</div>
					{e.summary && e.type !== "Message" && e.summary !== e.tool ? (
						<div className="mt-0.5 break-all font-mono text-xs text-stone-600 dark:text-stone-400">{e.summary}</div>
					) : null}
					{e.flags?.length ? (
						<div className="mt-1 flex flex-wrap gap-1">
							{e.flags.map((f) => (
								<span key={f} className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-[11px] text-stone-700 dark:bg-stone-800 dark:text-stone-300">
									{m.SEQUENCE_FLAG_LABELS[f] || f}
								</span>
							))}
						</div>
					) : null}
					{steps[e.id] ? (
						<>
							<button
								type="button"
								aria-expanded={!!open[e.id]}
								className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline dark:text-sky-400"
								onClick={() => setOpen((o) => ({ ...o, [e.id]: !o[e.id] }))}
							>
								{open[e.id] ? <ChevronDown className="h-3 w-3" aria-hidden /> : <ChevronRight className="h-3 w-3" aria-hidden />}
								{open[e.id] ? m.SEQUENCE_STEP_HIDE : m.SEQUENCE_STEP_SHOW}
							</button>
							{open[e.id] ? <StepCall step={steps[e.id]} /> : null}
						</>
					) : null}
				</li>
			))}
		</ol>
	);
}

// SHIELD: unified violations — the feed opens a sequence violation with this too.
export function SequenceViolationDetail({ id, onClose }: { id: string; onClose: () => void }) {
	const m = getMessage();
	const [load, setLoad] = useState<Load<ViolationRow>>({ state: "loading" });
	useEffect(() => {
		let live = true;
		setLoad({ state: "loading" });
		policiesApi<ViolationRow>(`/api/sequence-policies/violations/${encodeURIComponent(id)}`)
			.then((data) => live && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (!live) return;
				if (err instanceof PoliciesApiError && err.status === 403) setLoad({ state: "forbidden" });
				else setLoad({ state: "error", message: err instanceof Error ? err.message : m.SEQUENCE_DETAIL_NOT_FOUND });
			});
		return () => {
			live = false;
		};
	}, [id, m.SEQUENCE_DETAIL_NOT_FOUND]);
	const v = load.state === "ready" ? load.data : null;
	const hasToolSteps = !!v?.matched.some((e) => e.type !== "Message");
	// SHIELD: the full calls come from the session's traces, a separate read
	// that needs traces.read; the violation shows without them.
	const [steps, setSteps] = useState<Load<Record<string, ViolationStep>>>({ state: "loading" });
	useEffect(() => {
		if (!hasToolSteps) return;
		let live = true;
		setSteps({ state: "loading" });
		policiesApi<Record<string, ViolationStep>>(`/api/sequence-policies/violations/${encodeURIComponent(id)}/steps`)
			.then((data) => live && setSteps({ state: "ready", data: data || {} }))
			.catch((err: unknown) => {
				if (!live) return;
				if (err instanceof PoliciesApiError && err.status === 403) setSteps({ state: "forbidden" });
				else setSteps({ state: "error", message: m.SEQUENCE_STEPS_FAILED });
			});
		return () => {
			live = false;
		};
	}, [id, hasToolSteps, m.SEQUENCE_STEPS_FAILED]);
	const stepData = steps.state === "ready" ? steps.data : {};
	const stepsNote =
		!hasToolSteps || steps.state === "loading"
			? null
			: steps.state === "forbidden"
				? m.SEQUENCE_STEPS_FORBIDDEN
				: steps.state === "error"
					? steps.message
					: Object.keys(steps.data).length
						? null
						: m.SEQUENCE_STEPS_NONE;
	return (
		<Sheet open onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-lg">
				<SheetHeader>
					<SheetTitle>{v ? v.policyName : m.SEQUENCE_DETAIL_TITLE}</SheetTitle>
					<SheetDescription>{v ? v.message : ""}</SheetDescription>
				</SheetHeader>
				<div className="mt-4 space-y-4 text-sm">
					{load.state === "loading" ? <Loading /> : null}
					{load.state === "forbidden" ? <Forbidden message={m.SEQUENCE_FORBIDDEN} /> : null}
					{load.state === "error" ? <p className="text-red-700 dark:text-red-400">{load.message}</p> : null}
					{v ? (
						<>
							<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
								<dt className="text-stone-500 dark:text-stone-400">{m.SEQUENCE_COL_WHEN}</dt>
								<dd className="tabular-nums">{formatDateTime(v.occurredAt)}</dd>
								<dt className="text-stone-500 dark:text-stone-400">{m.SEQUENCE_COL_OUTCOME}</dt>
								<dd className="flex items-center gap-2">
									<Outcome row={v} />
									<SeverityBadge severity={v.severity} />
								</dd>
								<dt className="text-stone-500 dark:text-stone-400">{m.SEQUENCE_DETAIL_FOUND_BY}</dt>
								<dd>
									{originLabel(v.origin)} · {whereLabel(v)}
								</dd>
								<dt className="text-stone-500 dark:text-stone-400">{m.SEQUENCE_COL_WHO}</dt>
								<dd>
									<Who row={v} />
								</dd>
								<dt className="text-stone-500 dark:text-stone-400">{m.SEQUENCE_DETAIL_SESSION}</dt>
								<dd className="break-all font-mono text-xs">{v.sessionId}</dd>
							</dl>
							<section>
								<h3 className="mb-3 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.SEQUENCE_DETAIL_TIMELINE}</h3>
								<Timeline events={v.matched} triggerId={v.matched[v.matched.length - 1]?.id || ""} steps={stepData} />
								{stepsNote ? <p className="mt-4 text-xs text-amber-700 dark:text-amber-400">{stepsNote}</p> : null}
								<p className="mt-4 text-xs text-stone-500 dark:text-stone-400">{m.SEQUENCE_DETAIL_SUMMARIES_NOTE}</p>
							</section>
						</>
					) : null}
				</div>
			</SheetContent>
		</Sheet>
	);
}

export default function SequenceViolations({ initialViolation, onCloseViolation }: { initialViolation?: string; onCloseViolation?: () => void }) {
	// SHIELD: drill-down (drill3) — a trend bar narrows the shared time range to its bucket.
	const narrowToBucket = useNarrowToBucket();
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const scopeKey = useScopeKey();
	const [filters, setFilters] = useState<Filters>(NO_FILTERS);
	const [load, setLoad] = useState<Load<ViolationsReport>>({ state: "loading" });
	const [open, setOpen] = useState<string>(initialViolation && /^[0-9a-f]{32}$/.test(initialViolation) ? initialViolation : "");

	const fetchNow = useCallback(() => {
		if (scopeKey === null || !filter.timeLimit.start || !filter.timeLimit.end) return;
		let live = true;
		setLoad({ state: "loading" });
		const scoped = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
		policiesApi<ViolationsReport>("/api/sequence-policies/violations", {
			method: "POST",
			body: JSON.stringify({ ...getFilterParamsForDashboard(filter), ...scoped }),
		})
			.then((data) => live && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (!live) return;
				if (err instanceof PoliciesApiError && err.status === 403) setLoad({ state: "forbidden" });
				else setLoad({ state: "error", message: m.SEQUENCE_VIOLATIONS_FAILED });
			});
		return () => {
			live = false;
		};
	}, [scopeKey, filter, filters, m.SEQUENCE_VIOLATIONS_FAILED]);

	useEffect(() => fetchNow(), [fetchNow]);

	const detail = open ? (
		<SequenceViolationDetail
			id={open}
			onClose={() => {
				setOpen("");
				onCloseViolation?.();
			}}
		/>
	) : null;

	if (load.state === "loading")
		return (
			<>
				<Loading />
				{detail}
			</>
		);
	if (load.state === "forbidden") return <Forbidden message={m.SEQUENCE_FORBIDDEN} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={fetchNow} />;
	const report = load.data;
	const s = report.summary;
	const policyOptions = report.byPolicy.map((p) => ({ value: p.policyId, label: p.policyName || p.policyId }));

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<FilterSelect
					label={m.SEQUENCE_FILTER_ACTIONS}
					value={filters.action}
					options={[
						{ value: "block", label: m.SEQUENCE_ACTION_BLOCK },
						{ value: "warn", label: m.SEQUENCE_ACTION_WARN },
					]}
					onChange={(v) => setFilters((f) => ({ ...f, action: v }))}
				/>
				<FilterSelect
					label={m.SEQUENCE_FILTER_ORIGINS}
					value={filters.origin}
					options={Object.keys(m.SEQUENCE_ORIGIN_LABELS).map((value) => ({ value, label: originLabel(value) }))}
					onChange={(v) => setFilters((f) => ({ ...f, origin: v }))}
				/>
				<FilterSelect
					label={m.SEQUENCE_FILTER_SEVERITIES}
					value={filters.severity}
					options={(["critical", "warning", "info"] as const).map((value) => ({ value, label: m.SEQUENCE_SEVERITY_LABELS[value] }))}
					onChange={(v) => setFilters((f) => ({ ...f, severity: v }))}
				/>
				<FilterSelect
					label={m.SEQUENCE_FILTER_POLICIES}
					value={filters.policyId}
					options={policyOptions}
					onChange={(v) => setFilters((f) => ({ ...f, policyId: v }))}
				/>
			</div>

			<div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
				<Tile label={m.SEQUENCE_TILE_VIOLATIONS} value={s.violations} />
				<Tile label={m.SEQUENCE_TILE_BLOCKED} value={s.blocked} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.SEQUENCE_TILE_WARNED} value={s.warned} />
				<Tile label={m.SEQUENCE_TILE_UNENFORCED} value={s.unenforced} hint={m.SEQUENCE_TILE_UNENFORCED_HINT} tone={s.unenforced ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile label={m.SEQUENCE_TILE_SESSIONS} value={s.sessions} />
			</div>

			{!s.violations ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<ShieldCheck className="mx-auto h-8 w-8 text-emerald-600 dark:text-emerald-400" aria-hidden />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.SEQUENCE_EMPTY_TITLE}</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">{m.SEQUENCE_EMPTY_BODY}</p>
				</div>
			) : (
				<>
					<div className="grid gap-4 lg:grid-cols-3">
						<div className="lg:col-span-2">
							<Panel title={m.SEQUENCE_PANEL_TREND}>
								<div className="h-56">
									<ResponsiveContainer width="100%" height="100%">
										<BarChart data={report.trend} className="cursor-pointer" onClick={narrowToBucket((report.trend).map((t) => t.bucket))}>
											<CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
											<XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
											<YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={32} />
											<Tooltip />
											<Legend wrapperStyle={{ fontSize: 12 }} />
											<Bar dataKey="blocked" name={m.SEQUENCE_ACTION_BLOCK} stackId="a" fill={SERIES.blocked} />
											<Bar dataKey="warned" name={m.SEQUENCE_ACTION_WARN} stackId="a" fill={SERIES.warned} />
										</BarChart>
									</ResponsiveContainer>
								</div>
							</Panel>
						</div>
						<Panel title={m.SEQUENCE_PANEL_POLICIES}>
							<ul className="space-y-1.5 text-sm">
								{report.byPolicy.map((p) => (
									<li key={p.policyId} className="flex items-center justify-between gap-2">
										<button
											type="button"
											onClick={() => setFilters((f) => ({ ...f, policyId: f.policyId === p.policyId ? "" : p.policyId }))}
											className="truncate text-left text-stone-800 hover:underline dark:text-stone-200"
										>
											{p.policyName || p.policyId}
										</button>
										<span className="tabular-nums text-stone-500 dark:text-stone-400">
											{p.violations.toLocaleString()}
											{p.blocked ? <span className="ml-1 text-red-600 dark:text-red-400">({p.blocked})</span> : null}
										</span>
									</li>
								))}
							</ul>
						</Panel>
					</div>

					<Panel
						title={m.SEQUENCE_PANEL_VIOLATIONS}
						actions={report.truncated ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.SEQUENCE_TRUNCATED}</span> : undefined}
					>
						<div className="overflow-x-auto">
							<table className="w-full text-left text-sm">
								<thead className="text-xs text-stone-500 dark:text-stone-400">
									<tr className="border-b border-stone-200 dark:border-stone-800">
										<th className="py-2 pr-3 font-medium">{m.SEQUENCE_COL_WHEN}</th>
										<th className="py-2 pr-3 font-medium">{m.SEQUENCE_COL_OUTCOME}</th>
										<th className="py-2 pr-3 font-medium">{m.SEQUENCE_COL_POLICY}</th>
										<th className="py-2 pr-3 font-medium">{m.SEQUENCE_COL_WHERE}</th>
										<th className="py-2 pr-3 font-medium">{m.SEQUENCE_COL_WHO}</th>
									</tr>
								</thead>
								<tbody className="text-stone-800 dark:text-stone-200">
									{report.violations.map((r) => (
										<tr
											key={r.eventId}
											tabIndex={0}
											onClick={() => setOpen(r.eventId)}
											onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setOpen(r.eventId)}
											className="cursor-pointer border-b border-stone-100 align-top last:border-0 hover:bg-stone-50 focus:bg-stone-50 focus:outline-hidden dark:border-stone-800/60 dark:hover:bg-stone-800/40 dark:focus:bg-stone-800/40"
										>
											<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(r.occurredAt)}</td>
											<td className="py-2 pr-3">
												<Outcome row={r} />
											</td>
											<td className="py-2 pr-3">
												<div className="flex items-center gap-2">
													<span className="font-medium">{r.policyName}</span>
													<SeverityBadge severity={r.severity} />
												</div>
												<div className="text-xs text-stone-500 dark:text-stone-400">{r.message}</div>
											</td>
											<td className="py-2 pr-3">
												{whereLabel(r)}
												<div className="text-xs text-stone-500 dark:text-stone-400">
													{originLabel(r.origin)}
													{r.triggerTool ? ` · ${r.triggerTool}` : ""}
												</div>
											</td>
											<td className="py-2 pr-3" onClick={(e) => e.stopPropagation()}>
												<Who row={r} />
											</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					</Panel>
				</>
			)}
			{detail}
		</div>
	);
}
