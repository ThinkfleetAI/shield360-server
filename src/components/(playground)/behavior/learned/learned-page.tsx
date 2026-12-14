"use client";

/**
 * SHIELD: behavior learning — Telemetry → Behavior → Learned behavior.
 *
 * Zero configuration: the engine learns from traffic it already sees. In
 * order of what matters: what is unusual now, as plain sentences ranked by
 * severity, each with one recommended next action; apps and agents with how
 * far their learning has got ("learning: 2 of 7 days") and what they expect
 * next; the behaviors the engine found, to label; the protect control; and
 * how each learning source last ran, so nothing fails silently.
 *
 * Presentation only: the routes authorize, scope to the current environment
 * and refuse what the caller may not do. A project or environment switch
 * reloads everything.
 */

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Brain, Loader2, RefreshCw, X } from "lucide-react";
import { Area, Bar, BarChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Panel } from "@/components/(playground)/compliance/parts";
import { SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import ChartFrame from "@/components/charts/chart-frame";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { anomalySentence, factorText, learningText, patternSentence, predictionText } from "@/lib/behavior/traffic/describe";
import {
	PROTECT_CONFIDENCE,
	PROTECT_MODES,
	type AnomalyTriage,
	type AnomalyView,
	type LearnedOverview,
	type PatternLabel,
	type PatternView,
	type ProtectMode,
	type SubjectView,
} from "@/lib/behavior/traffic/shared";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { cn } from "@/lib/utils";

const MUTED = "text-sm text-stone-500 dark:text-stone-400";
const SMALL = "text-xs text-stone-500 dark:text-stone-400";
const TONE: Record<string, string> = {
	critical: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300",
	warning: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300",
	info: "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
};

async function request<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, { cache: "no-store", ...init, headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined) });
	const body = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(typeof body?.err === "string" ? body.err : getMessage().LB_LOAD_FAILED);
	return body.data as T;
}

/** The viewer's own clock: "3 AM" style, with the day when it is not today. */
function when(iso: string): string {
	const d = new Date(iso);
	const sameDay = d.toDateString() === new Date().toDateString();
	return d.toLocaleString(undefined, sameDay ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", hour: "numeric", minute: "2-digit" });
}

function Badge({ tone, children }: { tone: string; children: React.ReactNode }) {
	return <span className={`inline-flex rounded-sm border px-1.5 py-0.5 text-[11px] font-medium ${tone}`}>{children}</span>;
}

/** Actual against expected for the recent windows: a line and a dashed line, no axes. */
function RecentSpark({ recent }: { recent: SubjectView["recent"] }) {
	if (recent.length < 2) return null;
	const values = recent.flatMap((r) => [r[1], r[2] >= 0 ? r[2] : r[1]]);
	const max = Math.max(...values, 1);
	const pts = (i: number) => recent.map((r, k) => `${(k / (recent.length - 1)) * 100},${22 - ((i === 1 ? r[1] : r[2] >= 0 ? r[2] : r[1]) / max) * 20}`).join(" ");
	return (
		<svg viewBox="0 0 100 24" className="h-6 w-24" aria-hidden>
			<polyline points={pts(2)} fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="3 2" className="text-stone-400" />
			<polyline points={pts(1)} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-sky-600 dark:text-sky-400" />
		</svg>
	);
}

function AnomalyCard({ a, canManage, onTriage, onBlock }: { a: AnomalyView; canManage: boolean; onTriage: (id: string, s: AnomalyTriage) => void; onBlock: (a: AnomalyView) => void }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const p = a.provenance;
	// One recommended next action: block a busy unknown network, look into failures and drops, else say whether it is expected.
	const primary: "block" | "investigate" | "expected" =
		a.blockTarget && a.severity === "critical" ? "block" : a.factors[0]?.kind === "status_shift" || a.factors[0]?.kind === "volume_drop" ? "investigate" : "expected";
	const label = { block: m.LB_ACTION_BLOCK, investigate: m.LB_ACTION_INVESTIGATE, expected: m.LB_ACTION_EXPECTED }[primary];
	const act = () => (primary === "block" ? onBlock(a) : onTriage(a.id, primary === "investigate" ? "investigating" : "expected"));
	return (
		<li className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="lb-anomaly">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="flex min-w-0 flex-col gap-1">
					<div className="flex flex-wrap items-center gap-2">
						<Badge tone={TONE[a.severity]}>{m.LB_SEVERITY_LABELS[a.severity]}</Badge>
						<span className={SMALL}>{m.LB_CONFIDENCE(Math.round(a.confidence * 100))}</span>
						{a.status !== "open" ? <span className={SMALL}>· {m.LB_STATUS_LABELS[a.status]}</span> : null}
					</div>
					<p className="text-sm text-stone-900 dark:text-stone-100">{anomalySentence(a, when(a.windowStart))}</p>
					{a.protect ? (
						<p className={SMALL}>
							{m.LB_PROTECT_OUTCOMES[a.protect.outcome] ?? a.protect.outcome}
							{a.protect.reason ? ` (${m.LB_PROTECT_REASONS[a.protect.reason] ?? a.protect.reason})` : ""}
						</p>
					) : null}
				</div>
				{canManage && a.status !== "blocked" ? (
					<div className="flex flex-wrap items-center gap-2">
						<Button size="sm" variant={primary === "block" ? "destructive" : "outline"} onClick={act}>
							{label}
						</Button>
						{primary !== "expected" ? (
							<button type="button" className="text-xs text-stone-600 underline dark:text-stone-300" onClick={() => onTriage(a.id, "expected")}>
								{m.LB_ACTION_EXPECTED}
							</button>
						) : null}
						<button type="button" className="text-xs text-stone-600 underline dark:text-stone-300" onClick={() => onTriage(a.id, "resolved")}>
							{m.LB_ACTION_RESOLVE}
						</button>
					</div>
				) : null}
			</div>
			<button type="button" className="self-start text-xs text-sky-700 underline dark:text-sky-300" aria-expanded={open} onClick={() => setOpen(!open)}>
				{m.LB_WHY}
			</button>
			{open ? (
				<div className="flex flex-col gap-1">
					<ul className="list-disc pl-5 text-xs text-stone-700 dark:text-stone-300">
						{a.factors.map((f, i) => (
							<li key={i}>{factorText(f)}</li>
						))}
					</ul>
					<p className={SMALL}>{m.LB_PROVENANCE(p.windowsLearned, p.daysLearned, p.baseline ? m.LB_BASIS_LABELS[p.baseline] : m.LB_NO_BASIS, p.confirmed, p.dismissed)}</p>
				</div>
			) : null}
		</li>
	);
}

function WeekChart({ subject }: { subject: SubjectView }) {
	const m = getMessage();
	const data = subject.hourOfWeek.map((v, i) => ({ slot: `${m.LB_WEEKDAYS[Math.floor(i / 24)]} ${String(i % 24).padStart(2, "0")}`, value: v }));
	const any = data.some((d) => d.value > 0);
	return (
		<ChartFrame
			title={m.LB_CHART_WEEK_TITLE}
			measure={m.LB_CHART_WEEK_MEASURE}
			period={m.LB_CHART_PERIOD_WEEK}
			scope={subject.label}
			state={any ? "ready" : "empty"}
			empty={m.LB_CHART_EMPTY_WEEK}
			table={
				<Table className="text-xs">
					<TableHeader>
						<TableRow>
							<TableHead>{m.LB_COL_HOUR}</TableHead>
							<TableHead>{m.LB_COL_VALUE}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{data
							.filter((d) => d.value > 0)
							.map((d) => (
								<TableRow key={d.slot}>
									<TableCell>{d.slot}</TableCell>
									<TableCell className="tabular-nums">{d.value}</TableCell>
								</TableRow>
							))}
					</TableBody>
				</Table>
			}
		>
			<div className="h-40 w-full">
				<ResponsiveContainer>
					{/* noDrill: the learned baseline (a model of normal), not records. */}
					<BarChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
						<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" vertical={false} />
						<XAxis dataKey="slot" interval={23} tick={{ fontSize: 10 }} />
						<YAxis tick={{ fontSize: 10 }} width={40} />
						<Tooltip />
						<Bar dataKey="value" name={m.LB_SERIES_EXPECTED} fill="currentColor" className="text-sky-600 dark:text-sky-400" isAnimationActive={false} />
					</BarChart>
				</ResponsiveContainer>
			</div>
		</ChartFrame>
	);
}

function ActualChart({ subject }: { subject: SubjectView }) {
	const m = getMessage();
	const data = subject.recent.map(([at, actual, expected, low, high]) => ({
		at: new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }),
		actual,
		expected: expected >= 0 ? Math.round(expected * 10) / 10 : null,
		range: low >= 0 && high >= 0 ? [Math.round(low), Math.round(high)] : null,
	}));
	return (
		<ChartFrame
			title={m.LB_CHART_ACTUAL_TITLE}
			measure={m.LB_CHART_ACTUAL_MEASURE}
			period={m.LB_CHART_PERIOD_RECENT}
			scope={subject.label}
			state={data.length ? "ready" : "empty"}
			empty={m.LB_CHART_EMPTY_ACTUAL}
			hint={predictionText(subject.prediction)}
			table={
				<Table className="text-xs">
					<TableHeader>
						<TableRow>
							<TableHead>{m.LB_COL_TIME}</TableHead>
							<TableHead>{m.LB_SERIES_ACTUAL}</TableHead>
							<TableHead>{m.LB_SERIES_EXPECTED}</TableHead>
							<TableHead>{m.LB_SERIES_RANGE}</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{data.map((d, i) => (
							<TableRow key={i}>
								<TableCell>{d.at}</TableCell>
								<TableCell className="tabular-nums">{d.actual}</TableCell>
								<TableCell className="tabular-nums">{d.expected ?? "—"}</TableCell>
								<TableCell className="tabular-nums">{d.range ? `${d.range[0]}–${d.range[1]}` : "—"}</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			}
		>
			<div className="h-40 w-full">
				<ResponsiveContainer>
					{/* noDrill: the learned baseline and its band, not records. */}
					<ComposedChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
						<CartesianGrid strokeDasharray="3 3" className="stroke-stone-200 dark:stroke-stone-800" vertical={false} />
						<XAxis dataKey="at" tick={{ fontSize: 10 }} minTickGap={24} />
						<YAxis tick={{ fontSize: 10 }} width={40} />
						<Tooltip />
						<Area dataKey="range" name={m.LB_SERIES_RANGE} stroke="none" fill="currentColor" className="text-sky-200 dark:text-sky-900" isAnimationActive={false} />
						<Line dataKey="expected" name={m.LB_SERIES_EXPECTED} stroke="#78716c" strokeDasharray="4 3" dot={false} isAnimationActive={false} />
						<Line dataKey="actual" name={m.LB_SERIES_ACTUAL} stroke="#0284c7" dot={false} isAnimationActive={false} />
					</ComposedChart>
				</ResponsiveContainer>
			</div>
		</ChartFrame>
	);
}

function Distributions({ subject }: { subject: SubjectView }) {
	const m = getMessage();
	const facets = Object.entries(subject.distributions);
	if (!facets.length) return null;
	return (
		<div className="grid gap-3 sm:grid-cols-2">
			{facets.map(([facet, rows]) => (
				<div key={facet} className="flex flex-col gap-1">
					<p className="text-xs font-medium text-stone-700 dark:text-stone-200">{m.LB_FACET_LABELS[facet] ?? facet}</p>
					{rows!.slice(0, 5).map((r) => (
						<div key={r.value} className="flex items-center gap-2 text-xs">
							<span className="w-40 truncate text-stone-700 dark:text-stone-300" title={r.value}>
								{r.value === "_other" ? m.LB_OTHER : r.value}
							</span>
							<span className="h-1.5 flex-1 rounded bg-stone-100 dark:bg-stone-800">
								<span className="block h-1.5 rounded bg-sky-500" style={{ width: `${Math.round(r.share * 100)}%` }} />
							</span>
							<span className="w-10 text-right tabular-nums text-stone-500">{Math.round(r.share * 100)}%</span>
						</div>
					))}
				</div>
			))}
		</div>
	);
}

type Detail = { subject: SubjectView; routes: SubjectView[]; patterns: PatternView[] };

function SubjectDetail({ id, onClose }: { id: string; onClose: () => void }) {
	const m = getMessage();
	const [state, setState] = useState<{ data: Detail | null; error: string | null }>({ data: null, error: null });
	useEffect(() => {
		let live = true;
		setState({ data: null, error: null });
		request<Detail>(`/api/telemetry/behavior/learned/subjects/${encodeURIComponent(id)}`)
			.then((data) => live && setState({ data, error: null }))
			.catch((err) => live && setState({ data: null, error: err instanceof Error ? err.message : String(err) }));
		return () => {
			live = false;
		};
	}, [id]);
	const d = state.data;
	return (
		<Panel
			title={d ? d.subject.label : m.LB_LOADING}
			actions={
				<Button size="sm" variant="ghost" onClick={onClose} aria-label={m.LB_DETAIL_CLOSE}>
					<X className="h-4 w-4" aria-hidden />
				</Button>
			}
		>
			{state.error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{state.error}</p> : null}
			{!d && !state.error ? (
				<p role="status" className={`flex items-center gap-2 ${MUTED}`}>
					<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
					{m.LB_LOADING}
				</p>
			) : null}
			{d ? (
				<div className="flex flex-col gap-4" data-testid="lb-detail">
					<p className={SMALL}>
						{m.LB_KIND_LABELS[d.subject.kind]} · {m.LB_SOURCE_LABELS[d.subject.source]} · {learningText(d.subject.learning)}
					</p>
					<div className="grid gap-4 lg:grid-cols-2">
						<WeekChart subject={d.subject} />
						<ActualChart subject={d.subject} />
					</div>
					<div className="flex flex-col gap-2">
						<p className="text-xs font-semibold text-stone-800 dark:text-stone-100">{m.LB_DISTRIBUTIONS_TITLE}</p>
						<Distributions subject={d.subject} />
					</div>
					{d.subject.nextRoutes.length ? (
						<div className="flex flex-col gap-1">
							<p className="text-xs font-semibold text-stone-800 dark:text-stone-100">{m.LB_NEXT_ROUTES_TITLE}</p>
							{d.subject.nextRoutes.map((r) => (
								<p key={r.from} className="text-xs text-stone-700 dark:text-stone-300">
									{m.LB_NEXT_ROUTE(r.from, r.next.map((n) => `${n.route} (${Math.round(n.probability * 100)}%)`).join(", "))}
								</p>
							))}
						</div>
					) : null}
					{d.routes.length ? (
						<div className="flex flex-col gap-1">
							<p className="text-xs font-semibold text-stone-800 dark:text-stone-100">{m.LB_ROUTES_TITLE}</p>
							<ul className="flex flex-col gap-1">
								{d.routes.map((r) => (
									<li key={r.id} className="flex flex-wrap items-center gap-3 text-xs text-stone-700 dark:text-stone-300">
										<span className="w-56 truncate font-mono" title={r.label}>
											{r.label}
										</span>
										<span>{learningText(r.learning)}</span>
										<span className="text-stone-500">{predictionText(r.prediction)}</span>
									</li>
								))}
							</ul>
						</div>
					) : null}
					{d.patterns.length ? (
						<ul className="list-disc pl-5 text-xs text-stone-700 dark:text-stone-300">
							{d.patterns.map((p) => (
								<li key={p.id}>{patternSentence(p)}</li>
							))}
						</ul>
					) : null}
				</div>
			) : null}
		</Panel>
	);
}

function ProtectPanel({ data, onSaved }: { data: LearnedOverview; onSaved: (p: LearnedOverview["protect"]) => void }) {
	const m = getMessage();
	const [mode, setMode] = useState<ProtectMode>(data.protect.mode);
	const [confidence, setConfidence] = useState(data.protect.minConfidence);
	const [autoAct, setAutoAct] = useState(data.protect.autoAct);
	const [status, setStatus] = useState<{ saving: boolean; error: string | null; saved: boolean }>({ saving: false, error: null, saved: false });
	useEffect(() => {
		setMode(data.protect.mode);
		setConfidence(data.protect.minConfidence);
		setAutoAct(data.protect.autoAct);
	}, [data.protect]);
	const save = async () => {
		setStatus({ saving: true, error: null, saved: false });
		try {
			const res = await request<{ protect: LearnedOverview["protect"] }>("/api/telemetry/behavior/learned/protect", { method: "PUT", body: JSON.stringify({ mode, minConfidence: confidence, autoAct }) });
			onSaved(res.protect);
			setStatus({ saving: false, error: null, saved: true });
		} catch (err) {
			setStatus({ saving: false, error: err instanceof Error ? err.message : String(err), saved: false });
		}
	};
	return (
		<div className="flex flex-col gap-3" data-testid="lb-protect">
			<p className={SMALL}>{m.LB_PROTECT_HELP}</p>
			<div className="flex flex-wrap items-center gap-3 text-xs text-stone-700 dark:text-stone-200">
				<label className="flex items-center gap-2">
					{m.LB_PROTECT_MODE}
					<select aria-label={m.LB_PROTECT_MODE} className={cn(SELECT_CLASSES, "w-36")} value={mode} onChange={(e) => setMode(e.target.value as ProtectMode)}>
						{PROTECT_MODES.map((x) => (
							<option key={x} value={x}>
								{m.LB_PROTECT_MODES[x]}
							</option>
						))}
					</select>
				</label>
				<label className="flex items-center gap-2">
					{m.LB_PROTECT_CONFIDENCE}
					<input
						type="number"
						aria-label={m.LB_PROTECT_CONFIDENCE}
						className={cn(SELECT_CLASSES, "w-20")}
						min={PROTECT_CONFIDENCE.min}
						max={PROTECT_CONFIDENCE.max}
						step={0.01}
						value={confidence}
						disabled={mode === "off"}
						onChange={(e) => setConfidence(Number(e.target.value))}
					/>
				</label>
				<label className="flex items-center gap-2">
					<input type="checkbox" checked={autoAct} onChange={(e) => setAutoAct(e.target.checked)} />
					{m.LB_PROTECT_AUTO}
				</label>
				<Button size="sm" onClick={save} disabled={status.saving}>
					{m.LB_PROTECT_SAVE}
				</Button>
			</div>
			{!autoAct && (mode === "challenge" || mode === "block") ? <p className={SMALL}>{m.LB_PROTECT_AUTO_OFF}</p> : null}
			{status.saved ? <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">{m.LB_PROTECT_SAVED}</p> : null}
			{status.error ? <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{status.error}</p> : null}
		</div>
	);
}

function PatternRow({ p, canManage, onLabel }: { p: PatternView; canManage: boolean; onLabel: (id: string, label: PatternLabel) => void }) {
	const m = getMessage();
	return (
		<li className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 py-2 last:border-0 dark:border-stone-800" data-testid="lb-pattern">
			<div className="flex min-w-0 flex-col">
				<span className="text-sm text-stone-800 dark:text-stone-100">{patternSentence(p)}</span>
				<span className={SMALL}>{m.LB_LABEL_TAGS[p.tag]}</span>
			</div>
			{canManage ? (
				<div className="flex items-center gap-2">
					<Button size="sm" variant={p.tag === "expected" ? "default" : "outline"} onClick={() => onLabel(p.id, "expected")}>
						{m.LB_LABEL_EXPECTED}
					</Button>
					<Button size="sm" variant={p.tag === "unexpected" ? "default" : "outline"} onClick={() => onLabel(p.id, "unexpected")}>
						{m.LB_LABEL_UNEXPECTED}
					</Button>
					{p.tag !== "unlabeled" ? (
						<button type="button" className="text-xs text-stone-600 underline dark:text-stone-300" onClick={() => onLabel(p.id, "unlabeled")}>
							{m.LB_LABEL_CLEAR}
						</button>
					) : null}
				</div>
			) : null}
		</li>
	);
}

export default function LearnedBehaviorPage() {
	const m = getMessage();
	const project = useRootStore(getCurrentProject);
	const environment = useRootStore(getCurrentProjectEnvironment);
	const scopeKey = `${project?.id ?? ""}\u0000${environment ?? ""}`;
	const [state, setState] = useState<{ status: "loading" | "ready" | "error"; data: LearnedOverview | null; error: string | null }>({ status: "loading", data: null, error: null });
	const [nonce, setNonce] = useState(0);
	const [selected, setSelected] = useState<string | null>(null);
	const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
	const reload = useCallback(() => setNonce((n) => n + 1), []);

	useEffect(() => {
		let live = true;
		setState((s) => ({ status: "loading", data: s.data, error: null }));
		request<LearnedOverview>("/api/telemetry/behavior/learned")
			.then((data) => live && setState({ status: "ready", data, error: null }))
			.catch((err) => live && setState({ status: "error", data: null, error: err instanceof Error ? err.message : String(err) }));
		return () => {
			live = false;
		};
	}, [scopeKey, nonce]);
	useEffect(() => setSelected(null), [scopeKey]);

	const act = async (work: () => Promise<string | null>) => {
		setNotice(null);
		try {
			const text = await work();
			if (text) setNotice({ tone: "ok", text });
			reload();
		} catch (err) {
			setNotice({ tone: "error", text: err instanceof Error ? err.message : String(err) });
		}
	};
	const triage = (id: string, status: AnomalyTriage) =>
		act(async () => {
			await request(`/api/telemetry/behavior/learned/anomalies/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status }) });
			return null;
		});
	const block = (a: AnomalyView) =>
		act(async () => {
			const r = await request<{ target: string; ttlMinutes: number }>(`/api/telemetry/behavior/learned/anomalies/${encodeURIComponent(a.id)}/block`, { method: "POST" });
			return m.LB_BLOCKED(r.target, r.ttlMinutes);
		});
	const label = (id: string, value: PatternLabel) =>
		act(async () => {
			await request(`/api/telemetry/behavior/learned/patterns/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ label: value }) });
			return null;
		});

	const data = state.data;
	let body: React.ReactNode;
	if (state.status === "error" && !data) {
		body = (
			<div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
				<span className="flex items-center gap-2 font-medium">
					<AlertTriangle className="h-4 w-4" aria-hidden />
					{m.LB_ERROR_TITLE}
				</span>
				<span>{state.error}</span>
				<Button size="sm" variant="outline" onClick={reload}>
					{m.LB_RETRY}
				</Button>
			</div>
		);
	} else if (!data) {
		body = (
			<div role="status" className={`flex items-center gap-2 ${MUTED}`}>
				<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
				{m.LB_LOADING}
			</div>
		);
	} else {
		const sources = Object.entries(data.run.sources);
		body = (
			<div className="flex flex-col gap-4">
				{!data.enabled ? <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">{m.LB_DISABLED}</p> : null}
				<p className="text-sm text-stone-700 dark:text-stone-200" data-testid="lb-summary">
					{data.learning.subjects ? m.LB_SUMMARY(data.learning.subjects, data.learning.ready, data.learning.daysLearned, data.learning.targetDays) : m.LB_SUMMARY_EMPTY}
				</p>
				{notice ? (
					<p role={notice.tone === "error" ? "alert" : "status"} className={`text-sm ${notice.tone === "error" ? "text-rose-700 dark:text-rose-300" : "text-emerald-700 dark:text-emerald-300"}`}>
						{notice.text}
					</p>
				) : null}
				<Panel title={m.LB_ANOMALIES_TITLE}>
					{data.anomalies.length ? (
						<ul className="flex flex-col gap-2">
							{data.anomalies.map((a) => (
								<AnomalyCard key={a.id} a={a} canManage={data.canManage} onTriage={triage} onBlock={block} />
							))}
						</ul>
					) : (
						<div className="flex flex-col gap-1" data-testid="lb-anomalies-empty">
							<p className="text-sm text-stone-700 dark:text-stone-200">{m.LB_ANOMALIES_EMPTY}</p>
							<p className={SMALL}>{m.LB_ANOMALIES_LEARNING}</p>
						</div>
					)}
				</Panel>
				{selected ? <SubjectDetail id={selected} onClose={() => setSelected(null)} /> : null}
				<Panel title={m.LB_SUBJECTS_TITLE}>
					{data.subjects.length ? (
						<div className="overflow-x-auto">
							<Table className="text-sm">
								<TableHeader>
									<TableRow>
										<TableHead>{m.LB_COL_SUBJECT}</TableHead>
										<TableHead>{m.LB_COL_SOURCE}</TableHead>
										<TableHead>{m.LB_COL_LEARNING}</TableHead>
										<TableHead>{m.LB_COL_NEXT}</TableHead>
										<TableHead>{m.LB_COL_RECENT}</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{data.subjects.map((s) => (
										<TableRow key={s.id} className="cursor-pointer" onClick={() => setSelected(s.id)} aria-selected={selected === s.id}>
											<TableCell className="max-w-[16rem] truncate">
												<button type="button" className="text-left text-sky-700 underline dark:text-sky-300" onClick={() => setSelected(s.id)}>
													{s.label}
												</button>
												<span className={`ml-2 ${SMALL}`}>{m.LB_KIND_LABELS[s.kind]}</span>
											</TableCell>
											<TableCell className="whitespace-nowrap text-xs">{m.LB_SOURCE_LABELS[s.source]}</TableCell>
											<TableCell className="whitespace-nowrap text-xs">{learningText(s.learning)}</TableCell>
											<TableCell className="text-xs">{predictionText(s.prediction)}</TableCell>
											<TableCell>
												<RecentSpark recent={s.recent} />
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						</div>
					) : (
						<p className={MUTED}>{m.LB_SUBJECTS_EMPTY}</p>
					)}
				</Panel>
				<Panel title={m.LB_PATTERNS_TITLE}>
					{data.patterns.length ? (
						<div className="flex flex-col gap-2">
							<p className={SMALL}>{m.LB_PATTERNS_HELP}</p>
							<ul>
								{data.patterns.map((p) => (
									<PatternRow key={p.id} p={p} canManage={data.canManage} onLabel={label} />
								))}
							</ul>
						</div>
					) : (
						<p className={MUTED}>{m.LB_PATTERNS_EMPTY}</p>
					)}
				</Panel>
				<Panel title={m.LB_PROTECT_TITLE}>
					<ProtectPanel data={data} onSaved={(protect) => setState((s) => (s.data ? { ...s, data: { ...s.data, protect } } : s))} />
				</Panel>
				<Panel title={m.LB_RUN_TITLE}>
					{sources.length ? (
						<ul className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-300" data-testid="lb-runs">
							{sources.map(([source, s]) => (
								<li key={source} className={s && s.status !== "ok" ? "text-amber-700 dark:text-amber-300" : undefined}>
									{m.LB_RUN_LINE(m.LB_SOURCE_LABELS[source] ?? source, m.LB_RUN_STATUS[s!.status] ?? s!.status, s!.reason ? (m.LB_RUN_REASONS[s!.reason] ?? s!.reason) : "", new Date(s!.at).toLocaleString())}
								</li>
							))}
						</ul>
					) : (
						<p className={MUTED}>{m.LB_RUN_NEVER}</p>
					)}
				</Panel>
			</div>
		);
	}

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				title={m.LB_TITLE}
				description={m.LB_DESCRIPTION}
				icon={<Brain className="h-4 w-4" />}
				actions={
					<Button size="sm" variant="outline" onClick={reload} disabled={state.status === "loading"}>
						<RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />
						{m.LB_REFRESH}
					</Button>
				}
			/>
			<section className="min-h-0 flex-1 space-y-4 overflow-auto bg-white p-4 dark:bg-stone-950">{body}</section>
		</div>
	);
}
