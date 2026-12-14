"use client";

/**
 * SHIELD: unified violations — Compliance → Policies → Violations.
 *
 * One feed for every enforcement outcome: sensitive data and AI-tool
 * decisions from the browser extension, the AI proxy, coding agents and the
 * SDK; sequence-policy violations; prompt-injection detections. A row opens
 * the detail its own page shows (the Data protection event sheet, the
 * sequence timeline, the detection's findings). Values are masked where they
 * were found; the feed never has more.
 */

import { useNarrowToBucket } from "@/components/charts/narrow-bucket";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ShieldCheck, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { clientLabel, kindLabel } from "@/components/(playground)/compliance/labels";
import GuardEventDetailSheet from "@/components/(playground)/compliance/guard-event-detail";
import { SequenceViolationDetail } from "@/components/(playground)/compliance/sequence-violations";
import { Failed, Forbidden, Loading, SELECT_CLASSES, SeverityBadge, useScopeKey } from "@/components/(playground)/alerts/parts";
import EntityLink from "@/components/(playground)/collector/entity-link";
import OpenCaseBar from "@/components/(playground)/cases/open-case-bar";
import getMessage from "@/constants/messages";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import type { FeedPage, FeedReport, FeedRow } from "@/lib/platform/compliance/violations-feed";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import { PoliciesApiError, policiesApi, type Load } from "./sequence-policies";
import { cn } from "@/lib/utils";

const SERIES = { blocked: "#dc2626", masked: "#d97706", warned: "#a8a29e", sentAnyway: "#ea580c", notEnforceable: "#ca8a04" };

type Filters = { category: string; outcome: string; channel: string; severity: string; policyId: string; person: string; kind: string };
const NO_FILTERS: Filters = { category: "", outcome: "", channel: "", severity: "", policyId: "", person: "", kind: "" };

const OUTCOME_TONE: Record<string, string> = {
	blocked: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	masked: "bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300",
	warned: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
	sent_anyway: "bg-orange-50 text-orange-800 dark:bg-orange-950/40 dark:text-orange-300",
	not_enforceable: "bg-yellow-50 text-yellow-800 dark:bg-yellow-950/40 dark:text-yellow-300",
	allowed: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300",
};

const labelOf = (labels: Record<string, string>, key: string) => labels[key] || key;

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

export function FeedOutcome({ outcome }: { outcome: string }) {
	return (
		<span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${OUTCOME_TONE[outcome] || OUTCOME_TONE.warned}`}>
			{labelOf(getMessage().UNIFIED_VIOLATIONS_OUTCOME_LABELS, outcome)}
		</span>
	);
}

const toolLabel = (r: FeedRow) => (r.channel === "gateway_agent" ? r.agent || clientLabel(r.tool) : clientLabel(r.tool));

function InjectionDetail({ row, onClose }: { row: FeedRow | null; onClose: () => void }) {
	const m = getMessage();
	const d = row?.injection;
	const dt = "text-stone-500 dark:text-stone-400";
	return (
		<Sheet open={!!row} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-lg">
				<SheetHeader>
					<SheetTitle>{m.UNIFIED_VIOLATIONS_INJECTION_TITLE}</SheetTitle>
					<SheetDescription>{m.UNIFIED_VIOLATIONS_INJECTION_DESCRIPTION}</SheetDescription>
				</SheetHeader>
				{row && d ? (
					<div className="mt-4 space-y-4 text-sm">
						<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
							<dt className={dt}>{m.UNIFIED_VIOLATIONS_COL_WHEN}</dt>
							<dd className="tabular-nums">{formatDateTime(row.occurredAt)}</dd>
							<dt className={dt}>{m.UNIFIED_VIOLATIONS_COL_OUTCOME}</dt>
							<dd className="flex items-center gap-2">
								<FeedOutcome outcome={row.outcome} />
								<SeverityBadge severity={row.severity} />
							</dd>
							<dt className={dt}>{m.UNIFIED_VIOLATIONS_COL_WHERE}</dt>
							<dd>
								{labelOf(m.UNIFIED_VIOLATIONS_CHANNEL_LABELS, row.channel)} · {toolLabel(row)}
							</dd>
							<dt className={dt}>{m.UNIFIED_VIOLATIONS_COL_WHO}</dt>
							<dd>{row.agent || <EntityLink kind="person" name={row.person} isolate />}</dd>
							<dt className={dt}>{m.UNIFIED_VIOLATIONS_INJECTION_CONTENT}</dt>
							<dd>{m.INJECTION_SOURCE_LABELS[d.source] || d.source || "—"}</dd>
							<dt className={dt}>{m.INJECTION_COL_SCORE}</dt>
							<dd className="tabular-nums">
								{d.score.toFixed(2)}
								{d.llmChecked ? ` · ${m.INJECTION_MODEL_CHECKED}` : ""}
							</dd>
							<dt className={dt}>{m.UNIFIED_VIOLATIONS_INJECTION_RULES}</dt>
							<dd className="break-all font-mono text-xs">{d.rules.join(", ") || "—"}</dd>
							{d.tool ? (
								<>
									<dt className={dt}>{m.UNIFIED_VIOLATIONS_INJECTION_TOOL}</dt>
									<dd>{d.tool}</dd>
								</>
							) : null}
							{d.hookEvent ? (
								<>
									<dt className={dt}>{m.UNIFIED_VIOLATIONS_INJECTION_HOOK}</dt>
									<dd>{d.hookEvent}</dd>
								</>
							) : null}
							{row.summary ? (
								<>
									<dt className={dt}>{m.UNIFIED_VIOLATIONS_INJECTION_SUBJECT}</dt>
									<dd className="break-all font-mono text-xs">{row.summary}</dd>
								</>
							) : null}
							{d.sessionId ? (
								<>
									<dt className={dt}>{m.UNIFIED_VIOLATIONS_INJECTION_SESSION}</dt>
									<dd className="break-all font-mono text-xs">{d.sessionId}</dd>
								</>
							) : null}
						</dl>
						<section>
							<h3 className="mb-2 text-sm font-semibold text-stone-900 dark:text-stone-100">{m.UNIFIED_VIOLATIONS_INJECTION_SNIPPETS}</h3>
							{d.findings.some((f) => f.snippet) ? (
								<ul className="space-y-1.5">
									{d.findings
										.filter((f) => f.snippet)
										.map((f, i) => (
											<li key={`${f.rule}-${i}`} className="rounded-sm border border-stone-200 p-2 dark:border-stone-800">
												<div className="text-xs text-stone-500 dark:text-stone-400">{m.INJECTION_CATEGORY_LABELS[f.category] || f.category || f.rule}</div>
												<code className="break-all text-xs">{f.snippet}</code>
											</li>
										))}
								</ul>
							) : (
								<p className="text-stone-500 dark:text-stone-400">{m.UNIFIED_VIOLATIONS_INJECTION_NO_SNIPPETS}</p>
							)}
						</section>
						<Link href="/compliance/prompt-injection" className="text-sm text-sky-700 underline dark:text-sky-400">
							{m.UNIFIED_VIOLATIONS_INJECTION_OPEN_PAGE}
						</Link>
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}

// SHIELD: security cases — `selected` and `onToggle` add a checkbox column for bulk triage.
function FeedTable({
	rows,
	onOpen,
	onPick,
	selected,
	onToggle,
}: {
	rows: FeedRow[];
	onOpen: (r: FeedRow) => void;
	onPick: (key: "person" | "kind", value: string) => void;
	selected?: Set<string>;
	onToggle?: (ids: string[], on: boolean) => void;
}) {
	const m = getMessage();
	const chip = "rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 hover:bg-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700";
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						{selected && onToggle ? (
							<th className="w-6 py-2 pr-2">
								<input
									type="checkbox"
									aria-label={m.CASES_SELECT_ALL}
									checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
									onChange={(e) => onToggle(rows.map((r) => r.id), e.target.checked)}
								/>
							</th>
						) : null}
						<th className="py-2 pr-3 font-medium">{m.UNIFIED_VIOLATIONS_COL_WHEN}</th>
						<th className="py-2 pr-3 font-medium">{m.UNIFIED_VIOLATIONS_COL_OUTCOME}</th>
						<th className="py-2 pr-3 font-medium">{m.UNIFIED_VIOLATIONS_COL_WHAT}</th>
						<th className="py-2 pr-3 font-medium">{m.UNIFIED_VIOLATIONS_COL_WHERE}</th>
						<th className="py-2 pr-3 font-medium">{m.UNIFIED_VIOLATIONS_COL_WHO}</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((r) => (
						<tr
							key={r.id}
							data-testid={`feed-row-${r.category}`}
							tabIndex={0}
							onClick={() => onOpen(r)}
							onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && onOpen(r)}
							className="cursor-pointer border-b border-stone-100 align-top last:border-0 hover:bg-stone-50 focus:bg-stone-50 focus:outline-hidden dark:border-stone-800/60 dark:hover:bg-stone-800/40 dark:focus:bg-stone-800/40"
						>
							{selected && onToggle ? (
								<td className="py-2 pr-2" onClick={(e) => e.stopPropagation()}>
									<input type="checkbox" aria-label={m.CASES_SELECT_ROW} checked={selected.has(r.id)} onChange={(e) => onToggle([r.id], e.target.checked)} />
								</td>
							) : null}
							<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(r.occurredAt)}</td>
							<td className="py-2 pr-3">
								<FeedOutcome outcome={r.outcome} />
							</td>
							<td className="py-2 pr-3">
								<div className="flex flex-wrap items-center gap-2">
									<span className="font-medium">{r.policyName || labelOf(m.UNIFIED_VIOLATIONS_CATEGORY_LABELS, r.category)}</span>
									<SeverityBadge severity={r.severity} />
									{r.policyVersion ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.UNIFIED_VIOLATIONS_POLICY_VERSION(r.policyVersion)}</span> : null}
								</div>
								{r.kinds.length ? (
									<div className="mt-1 flex flex-wrap gap-1" onClick={(e) => e.stopPropagation()}>
										{r.kinds.slice(0, 4).map((k) => (
											<button key={k} type="button" onClick={() => onPick("kind", k)} className={chip}>
												{r.category === "prompt_injection" ? m.INJECTION_CATEGORY_LABELS[k] || k : kindLabel(k)}
											</button>
										))}
									</div>
								) : null}
								{r.summary ? <div className="mt-0.5 max-w-md truncate font-mono text-xs text-stone-500 dark:text-stone-400">{r.summary}</div> : null}
								{r.reason ? (
									<div className="mt-0.5 max-w-md truncate text-xs text-orange-700 dark:text-orange-400">
										{m.UNIFIED_VIOLATIONS_REASON}: {r.reason}
									</div>
								) : null}
							</td>
							<td className="py-2 pr-3">
								{toolLabel(r)}
								<div className="text-xs text-stone-500 dark:text-stone-400">{labelOf(m.UNIFIED_VIOLATIONS_CHANNEL_LABELS, r.channel)}</div>
							</td>
							<td className="py-2 pr-3" onClick={(e) => e.stopPropagation()}>
								{r.person ? (
									<button type="button" onClick={() => onPick("person", r.person)} className="hover:underline">
										{r.person}
									</button>
								) : (
									<span>{r.agent || "—"}</span>
								)}
								{r.host ? (
									<div className="text-xs">
										<EntityLink kind="computer" name={r.host} isolate />
									</div>
								) : null}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

// SHIELD: risk register evidence links open unapproved-model decisions too.
const CATEGORY_PARAM = /^(sensitive_data|ai_tool|unapproved_model|sequence|prompt_injection)$/;

/** SHIELD: security drill-down — which violation a ?violation= value names, or null. Pure. */
export function parseViolationRef(value: string | undefined | null): { kind: "guard" | "sequence" | "injection"; id: string } | null {
	if (!value) return null;
	if (/^[0-9a-f]{32}$/.test(value)) return { kind: "sequence", id: value };
	const m = /^(guard|sequence|injection):([A-Za-z0-9_-]{1,64})$/.exec(value);
	return m ? { kind: m[1] as "guard" | "sequence" | "injection", id: m[2] } : null;
}

export default function ViolationsFeed({ initialViolation, onCloseViolation }: { initialViolation?: string; onCloseViolation?: () => void }) {
	// SHIELD: drill-down (drill3) — a trend bar narrows the shared time range to its bucket.
	const narrowToBucket = useNarrowToBucket();
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const filter = useRootStore(getFilterDetails);
	const scopeKey = useScopeKey();
	const initialCategory = params?.get("category") || "";
	// SHIELD: ?channel= narrows to one source (the browser extension's device page links here).
	const initialChannel = params?.get("channel") || "";
	const [filters, setFilters] = useState<Filters>({
		...NO_FILTERS,
		category: CATEGORY_PARAM.test(initialCategory) ? initialCategory : "",
		channel: Object.prototype.hasOwnProperty.call(m.UNIFIED_VIOLATIONS_CHANNEL_LABELS, initialChannel) ? initialChannel : "",
	});
	const [load, setLoad] = useState<Load<FeedReport>>({ state: "loading" });
	const [more, setMore] = useState(false);
	// SHIELD: security drill-down — ?violation= opens one violation by its feed id (`guard:`, `sequence:`, `injection:<event id>`, #19), or a bare sequence id.
	const linked = parseViolationRef(initialViolation);
	const [sequenceOpen, setSequenceOpen] = useState(linked?.kind === "sequence" ? linked.id : "");
	const [guardOpen, setGuardOpen] = useState<string | null>(linked?.kind === "guard" ? linked.id : null);
	const [injectionOpen, setInjectionOpen] = useState<FeedRow | null>(null);
	// SHIELD: security cases — rows picked for bulk triage.
	const [picked, setPicked] = useState<Set<string>>(() => new Set());
	const toggle = (ids: string[], on: boolean) =>
		setPicked((current) => {
			const next = new Set(current);
			for (const id of ids) (on ? next.add(id) : next.delete(id));
			return next;
		});
	const latest = useRef(0);

	const body = useCallback(
		(extra: Record<string, unknown> = {}) => {
			const scoped = Object.fromEntries(Object.entries(filters).filter(([, v]) => v));
			return JSON.stringify({ ...getFilterParamsForDashboard(filter), ...scoped, ...extra });
		},
		[filter, filters]
	);

	const fetchNow = useCallback(() => {
		if (scopeKey === null || !filter.timeLimit.start || !filter.timeLimit.end) return;
		const id = ++latest.current;
		setLoad({ state: "loading" });
		policiesApi<FeedReport>("/api/compliance/violations", { method: "POST", body: body() })
			.then((data) => id === latest.current && setLoad({ state: "ready", data }))
			.catch((err: unknown) => {
				if (id !== latest.current) return;
				if (err instanceof PoliciesApiError && err.status === 403) setLoad({ state: "forbidden" });
				else setLoad({ state: "error", message: m.UNIFIED_VIOLATIONS_FAILED });
			});
	}, [scopeKey, filter, body, m.UNIFIED_VIOLATIONS_FAILED]);

	useEffect(() => fetchNow(), [fetchNow]);

	// An injection detail needs its row: opened once the feed holds it.
	const injectionLinked = useRef(false);
	useEffect(() => {
		if (injectionLinked.current || linked?.kind !== "injection" || load.state !== "ready") return;
		const row = load.data.rows.find((r) => r.id === `injection:${linked.id}`);
		if (row) {
			injectionLinked.current = true;
			setInjectionOpen(row);
		}
	}, [load, linked?.kind, linked?.id]);

	const loadMore = async (cursor: string) => {
		const id = latest.current;
		setMore(true);
		try {
			const page = await policiesApi<FeedPage>("/api/compliance/violations", { method: "POST", body: body({ cursor }) });
			if (id !== latest.current) return;
			setLoad((current) => (current.state === "ready" ? { state: "ready", data: { ...current.data, rows: [...current.data.rows, ...page.rows], nextCursor: page.nextCursor } } : current));
		} catch {
			if (id === latest.current) setLoad({ state: "error", message: m.UNIFIED_VIOLATIONS_FAILED });
		} finally {
			setMore(false);
		}
	};

	const set = (key: keyof Filters, value: string) => setFilters((f) => ({ ...f, [key]: value }));
	const pick = (key: "person" | "kind", value: string) => setFilters((f) => ({ ...f, [key]: f[key] === value ? "" : value }));

	const open = (r: FeedRow) => {
		if (r.detailRef.kind === "guard_event") setGuardOpen(r.detailRef.id);
		else if (r.detailRef.kind === "sequence_violation") setSequenceOpen(r.detailRef.id);
		else setInjectionOpen(r);
	};

	const details = (
		<>
			{sequenceOpen ? (
				<SequenceViolationDetail
					id={sequenceOpen}
					onClose={() => {
						setSequenceOpen("");
						onCloseViolation?.();
					}}
				/>
			) : null}
			<GuardEventDetailSheet
				eventId={guardOpen}
				onClose={() => setGuardOpen(null)}
				onOpen={setGuardOpen}
				onFingerprint={(fingerprint) => router.push(`/compliance/data-protection?fingerprint=${encodeURIComponent(fingerprint)}`)}
			/>
			<InjectionDetail row={injectionOpen} onClose={() => setInjectionOpen(null)} />
		</>
	);

	if (load.state === "loading")
		return (
			<>
				<Loading />
				{details}
			</>
		);
	if (load.state === "forbidden") return <Forbidden message={m.UNIFIED_VIOLATIONS_FORBIDDEN} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={fetchNow} />;

	const report = load.data;
	const s = report.summary;
	const filtered = Object.values(filters).some(Boolean);
	const categoryOptions = report.categories.map((value) => ({ value, label: labelOf(m.UNIFIED_VIOLATIONS_CATEGORY_LABELS, value) }));
	const options = (labels: Record<string, string>) => Object.keys(labels).map((value) => ({ value, label: labels[value] }));
	const chips = (["person", "kind"] as const).filter((k) => filters[k]);

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center gap-2">
				<FilterSelect label={m.UNIFIED_VIOLATIONS_FILTER_CATEGORIES} value={filters.category} options={categoryOptions} onChange={(v) => set("category", v)} />
				<FilterSelect label={m.UNIFIED_VIOLATIONS_FILTER_OUTCOMES} value={filters.outcome} options={options(m.UNIFIED_VIOLATIONS_OUTCOME_LABELS)} onChange={(v) => set("outcome", v)} />
				<FilterSelect label={m.UNIFIED_VIOLATIONS_FILTER_CHANNELS} value={filters.channel} options={options(m.UNIFIED_VIOLATIONS_CHANNEL_LABELS)} onChange={(v) => set("channel", v)} />
				<FilterSelect
					label={m.UNIFIED_VIOLATIONS_FILTER_SEVERITIES}
					value={filters.severity}
					options={(["critical", "warning", "info"] as const).map((value) => ({ value, label: m.SEQUENCE_SEVERITY_LABELS[value] }))}
					onChange={(v) => set("severity", v)}
				/>
				<FilterSelect
					label={m.UNIFIED_VIOLATIONS_FILTER_POLICIES}
					value={filters.policyId}
					options={report.byPolicy.map((p) => ({ value: p.policyId, label: p.policyName || p.policyId }))}
					onChange={(v) => set("policyId", v)}
				/>
				{chips.map((key) => (
					<button
						key={key}
						type="button"
						aria-label={m.UNIFIED_VIOLATIONS_CLEAR_FILTER}
						onClick={() => set(key, "")}
						className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
					>
						{key === "kind" ? kindLabel(filters.kind) : filters.person}
						<X className="h-3 w-3" />
					</button>
				))}
				<div className="ml-auto flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
					<span>{m.UNIFIED_VIOLATIONS_SPECIALISED}</span>
					{report.categories.includes("sensitive_data") ? (
						<Link href="/compliance/data-protection" className="text-sky-700 underline dark:text-sky-400">
							{m.UNIFIED_VIOLATIONS_LINK_DATA_PROTECTION}
						</Link>
					) : null}
					{report.categories.includes("prompt_injection") ? (
						<Link href="/compliance/prompt-injection" className="text-sky-700 underline dark:text-sky-400">
							{m.UNIFIED_VIOLATIONS_LINK_PROMPT_INJECTION}
						</Link>
					) : null}
				</div>
			</div>

			{report.hidden.length ? (
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.UNIFIED_VIOLATIONS_HIDDEN_NOTE(report.hidden.map((c) => labelOf(m.UNIFIED_VIOLATIONS_CATEGORY_LABELS, c).toLowerCase()).join(", "))}
				</p>
			) : null}

			<div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
				<Tile label={m.UNIFIED_VIOLATIONS_TILE_VIOLATIONS} value={s.violations} />
				<Tile label={m.UNIFIED_VIOLATIONS_TILE_BLOCKED} value={s.blocked} hint={m.UNIFIED_VIOLATIONS_TILE_BLOCKED_HINT} tone="text-red-600 dark:text-red-400" />
				<Tile label={m.UNIFIED_VIOLATIONS_TILE_MASKED} value={s.masked} hint={m.UNIFIED_VIOLATIONS_TILE_MASKED_HINT} tone="text-amber-600 dark:text-amber-400" />
				<Tile label={m.UNIFIED_VIOLATIONS_TILE_WARNED} value={s.warned} hint={m.UNIFIED_VIOLATIONS_TILE_WARNED_HINT} />
				<Tile label={m.UNIFIED_VIOLATIONS_TILE_SENT_ANYWAY} value={s.sentAnyway} hint={m.UNIFIED_VIOLATIONS_TILE_SENT_ANYWAY_HINT} tone="text-orange-600 dark:text-orange-400" />
				<Tile
					label={m.UNIFIED_VIOLATIONS_TILE_NOT_ENFORCEABLE}
					value={s.notEnforceable}
					hint={m.UNIFIED_VIOLATIONS_TILE_NOT_ENFORCEABLE_HINT}
					tone={s.notEnforceable ? "text-amber-600 dark:text-amber-400" : undefined}
				/>
				<Tile label={m.UNIFIED_VIOLATIONS_TILE_PEOPLE} value={s.people} />
			</div>

			{!s.total ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<ShieldCheck className="mx-auto h-8 w-8 text-emerald-600 dark:text-emerald-400" aria-hidden />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{filtered ? m.UNIFIED_VIOLATIONS_EMPTY_FILTERED : m.UNIFIED_VIOLATIONS_EMPTY_TITLE}</p>
					{filtered ? null : <p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">{m.UNIFIED_VIOLATIONS_EMPTY_BODY}</p>}
				</div>
			) : (
				<>
					<Panel title={m.UNIFIED_VIOLATIONS_PANEL_TREND}>
						<div className="h-56">
							<ResponsiveContainer width="100%" height="100%">
								<BarChart data={report.trend} className="cursor-pointer" onClick={narrowToBucket((report.trend).map((t) => t.bucket))}>
									<CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
									<XAxis dataKey="bucket" tick={{ fontSize: 11 }} />
									<YAxis allowDecimals={false} tick={{ fontSize: 11 }} width={32} />
									<Tooltip />
									<Legend wrapperStyle={{ fontSize: 12 }} />
									<Bar dataKey="blocked" name={m.UNIFIED_VIOLATIONS_OUTCOME_LABELS.blocked} stackId="a" fill={SERIES.blocked} />
									<Bar dataKey="masked" name={m.UNIFIED_VIOLATIONS_OUTCOME_LABELS.masked} stackId="a" fill={SERIES.masked} />
									<Bar dataKey="warned" name={m.UNIFIED_VIOLATIONS_OUTCOME_LABELS.warned} stackId="a" fill={SERIES.warned} />
									<Bar dataKey="sentAnyway" name={m.UNIFIED_VIOLATIONS_OUTCOME_LABELS.sent_anyway} stackId="a" fill={SERIES.sentAnyway} />
									<Bar dataKey="notEnforceable" name={m.UNIFIED_VIOLATIONS_OUTCOME_LABELS.not_enforceable} stackId="a" fill={SERIES.notEnforceable} />
								</BarChart>
							</ResponsiveContainer>
						</div>
					</Panel>

					<Panel title={m.UNIFIED_VIOLATIONS_PANEL_FEED}>
						<OpenCaseBar rows={report.rows.filter((r) => picked.has(r.id))} onClear={() => setPicked(new Set())} />
						<FeedTable rows={report.rows} onOpen={open} onPick={pick} selected={picked} onToggle={toggle} />
						{report.nextCursor ? (
							<div className="mt-3 flex justify-center">
								<Button size="sm" variant="outline" disabled={more} onClick={() => loadMore(report.nextCursor as string)}>
									{more ? m.UNIFIED_VIOLATIONS_LOADING_MORE : m.UNIFIED_VIOLATIONS_LOAD_MORE}
								</Button>
							</div>
						) : null}
					</Panel>
				</>
			)}

			<p className="text-xs text-stone-500 dark:text-stone-400">{m.UNIFIED_VIOLATIONS_FOOTNOTE}</p>
			{details}
		</div>
	);
}

