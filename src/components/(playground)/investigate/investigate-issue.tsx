"use client";

// SHIELD: Investigate an issue — a person describes a problem in plain words;
// Shield360 guesses what to look at (apps, window, focus) for them to adjust,
// then investigates across the project's data and explains what happened,
// live: each check as it runs, then the answer with every claim's evidence as
// a chip that opens the data, the sources it read (and an honest "connect X"
// for the ones it could not), and follow-up questions in the same thread.
//
// One component for every place it is offered: Engineering's and Security's
// own Investigate pages (each opening only its own workspace's pages, through
// useWorkspaceHref) and the Rex panel (compact).

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import { AlertTriangle, CheckCircle2, CircleSlash, Copy, ExternalLink, Loader2, Lock, MinusCircle, Search, Share2, Sparkles, Trash2, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import getMessage from "@/constants/messages";
import { tidyAnalystSummary } from "@/lib/platform/analyst/summary-format";
import {
	CITATION,
	ISSUE_LIMITS,
	isTurnActive,
	type EvidenceItem,
	type IssueFocus,
	type IssuePlan,
	type IssueSource,
	type IssueThreadSummary,
	type IssueThreadView,
	type IssueTurnView,
	type IssueWorkspace,
	type ProgressLine,
	type SourceCoverage,
} from "@/lib/platform/analyst/issue/types";
import { formatDateTime } from "@/utils/date";
import { alertsApi } from "@/components/(playground)/alerts/parts";
import { ConfidenceBadge } from "@/components/(playground)/analyst/finding-body";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

export type IssuePrefill = { question?: string; apps?: string[]; from?: string; to?: string };

const API = "/api/analyst/issues";
const POLL_MS = 1_500;

/** Where to connect a source that had nothing: Engineering's setup pages, through the workspace gate (none from another workspace). */
function connectHref(source: IssueSource, inWorkspace: (href: string) => string | null): string | null {
	switch (source) {
		case "traces":
		case "logs":
		case "server_logs":
		case "errors":
		case "kubernetes":
			return inWorkspace("/setup");
		case "cloudwatch_logs":
		case "metrics":
			return inWorkspace("/telemetry/cloud");
		case "changes":
			return inWorkspace("/releases");
		default:
			return null;
	}
}

/** `<input type="datetime-local">` value in the browser's time zone, and back. */
const toLocalInput = (iso: string) => {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (value: string) => {
	const d = new Date(value);
	return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

function errorText(err: unknown, fallback: string) {
	return err instanceof Error && err.message ? err.message : fallback;
}

// ------------------------------------------------------------------ pieces

function ProgressIcon({ state }: { state: ProgressLine["state"] }) {
	if (state === "running") return <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-violet-600 dark:text-violet-300" aria-hidden />;
	if (state === "failed") return <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" aria-hidden />;
	if (state === "denied") return <Lock className="h-3.5 w-3.5 shrink-0 text-stone-400" aria-hidden />;
	if (state === "empty") return <MinusCircle className="h-3.5 w-3.5 shrink-0 text-stone-400" aria-hidden />;
	return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />;
}

function ProgressList({ lines, active }: { lines: ProgressLine[]; active: boolean }) {
	const m = getMessage();
	if (!lines.length && !active) return null;
	return (
		<div className="space-y-1" aria-live="polite" data-testid="issue-progress">
			<p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">{m.ISSUE_PROGRESS_TITLE}</p>
			<ul className="space-y-1">
				{lines.map((line, i) => (
					<li key={`${line.tool}-${i}`} className="flex items-start gap-2 text-xs text-stone-700 dark:text-stone-300">
						<ProgressIcon state={line.state} />
						<span>{line.text}</span>
					</li>
				))}
				{active && !lines.some((l) => l.state === "running") ? (
					<li className="flex items-center gap-2 text-xs text-stone-500">
						<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
						{lines.length ? m.ISSUE_WORKING : m.ISSUE_STARTING}
					</li>
				) : null}
			</ul>
		</div>
	);
}

/** One piece of evidence: what was read, the query in plain words, and a link to the data when this workspace may open it. */
function EvidenceChip({ item, inWorkspace }: { item: EvidenceItem; inWorkspace: (href: string) => string | null }) {
	const m = getMessage();
	const external = !!item.href && item.href.startsWith("https://");
	// SHIELD: drill-down — where this workspace has no copy of the page, the same records in its own logs or traces (#23).
	const href = item.href ? (external ? item.href : (inWorkspace(item.href) ?? (item.alt ? inWorkspace(item.alt) : null))) : item.alt ? inWorkspace(item.alt) : null;
	const body = (
		<>
			<span className="rounded-sm bg-violet-100 px-1 font-mono text-[10px] font-semibold text-violet-800 dark:bg-violet-950 dark:text-violet-200">{item.id}</span>
			<span className="min-w-0 truncate">{item.label}</span>
			<span className="shrink-0 text-[10px] text-stone-400">{m.INVESTIGATE_SOURCE_LABELS[item.source]}</span>
			{href ? <ExternalLink className="h-3 w-3 shrink-0 text-stone-400" aria-hidden /> : null}
		</>
	);
	const className = "flex min-w-0 items-center gap-1.5 rounded-md border border-stone-200 px-2 py-1 text-xs text-stone-700 dark:border-stone-800 dark:text-stone-300";
	const title = `${item.query}${!href && item.href ? ` — ${m.ISSUE_EVIDENCE_NOT_HERE}` : external ? ` — ${m.ISSUE_EVIDENCE_EXTERNAL}` : ""}`;
	return (
		<li id={`issue-evidence-${item.id}`} className="min-w-0">
			{href ? (
				external ? (
					<a href={href} target="_blank" rel="noopener noreferrer" className={`${className} hover:border-violet-300 hover:bg-violet-50/60 dark:hover:bg-violet-950/30`} title={title}>
						{body}
					</a>
				) : (
					<Link href={href} className={`${className} hover:border-violet-300 hover:bg-violet-50/60 dark:hover:bg-violet-950/30`} title={title}>
						{body}
					</Link>
				)
			) : (
				<span className={className} title={title}>
					{body}
				</span>
			)}
		</li>
	);
}

/** The answer, its [E3] citations turned into chips that jump to the evidence. */
function Answer({ text, evidence }: { text: string; evidence: EvidenceItem[] }) {
	const known = useMemo(() => new Set(evidence.map((e) => e.id)), [evidence]);
	const linked = useMemo(() => tidyAnalystSummary(text).replace(CITATION, (whole, id: string) => (known.has(id) ? `[${id}](#issue-evidence-${id})` : "")), [text, known]);
	const byId = useMemo(() => new Map(evidence.map((e) => [e.id, e])), [evidence]);
	return (
		<div className="prose prose-sm max-w-none prose-stone prose-headings:mb-1.5 prose-headings:mt-4 prose-headings:text-[13px] prose-headings:font-semibold prose-headings:uppercase prose-headings:tracking-wide prose-headings:text-stone-500 first:prose-headings:mt-0 prose-p:my-1.5 prose-p:leading-6 prose-ul:my-1.5 prose-li:my-0.5 dark:prose-invert dark:prose-headings:text-stone-400">
			<ReactMarkdown
				components={{
					a: ({ href, children }) => {
						const id = typeof href === "string" && href.startsWith("#issue-evidence-") ? href.slice("#issue-evidence-".length) : null;
						if (!id) return <span>{children}</span>;
						const item = byId.get(id);
						return (
							<a
								href={href}
								title={item ? `${item.label} — ${item.query}` : undefined}
								className="mx-0.5 inline-flex items-center rounded-sm bg-violet-100 px-1 font-mono text-[10px] font-semibold text-violet-800 no-underline hover:bg-violet-200 dark:bg-violet-950 dark:text-violet-200"
								onClick={(event) => {
									event.preventDefault();
									const target = document.getElementById(`issue-evidence-${id}`);
									target?.scrollIntoView({ behavior: "smooth", block: "nearest" });
									target?.classList.add("ring-2", "ring-violet-300");
									window.setTimeout(() => target?.classList.remove("ring-2", "ring-violet-300"), 1_500);
								}}
							>
								{children}
							</a>
						);
					},
				}}
			>
				{linked}
			</ReactMarkdown>
		</div>
	);
}

function Sources({ sources, inWorkspace }: { sources: SourceCoverage[]; inWorkspace: (href: string) => string | null }) {
	const m = getMessage();
	if (!sources.length) return null;
	return (
		<div className="space-y-1">
			<p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">{m.ISSUE_SOURCES_TITLE}</p>
			<ul className="flex flex-wrap gap-1.5">
				{sources.map((s) => {
					const tone =
						s.state === "read"
							? "border-emerald-200 text-emerald-800 dark:border-emerald-900 dark:text-emerald-300"
							: s.state === "failed"
								? "border-rose-200 text-rose-800 dark:border-rose-900 dark:text-rose-300"
								: "border-stone-200 text-stone-600 dark:border-stone-800 dark:text-stone-400";
					const connect = s.state === "empty" || s.state === "not_connected" ? connectHref(s.source, inWorkspace) : null;
					return (
						<li key={s.source} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${tone}`} title={s.state === "read" ? undefined : m.ISSUE_CONNECT_HINTS[s.source]}>
							{s.state === "read" ? <CheckCircle2 className="h-3 w-3" aria-hidden /> : s.state === "denied" ? <Lock className="h-3 w-3" aria-hidden /> : <CircleSlash className="h-3 w-3" aria-hidden />}
							{m.INVESTIGATE_SOURCE_LABELS[s.source]}: {m.ISSUE_SOURCE_STATES[s.state]}
							{connect ? (
								<Link href={connect} className="ml-1 font-medium underline">
									{m.ISSUE_CONNECT}
								</Link>
							) : null}
						</li>
					);
				})}
			</ul>
		</div>
	);
}

function TurnBlock({ turn, inWorkspace, compact }: { turn: IssueTurnView; inWorkspace: (href: string) => string | null; compact: boolean }) {
	const m = getMessage();
	const active = isTurnActive(turn.status);
	const nothingRead = turn.status === "done" && turn.sources.length > 0 && !turn.sources.some((s) => s.state === "read");
	return (
		<section className="space-y-3 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid="issue-turn">
			<p className="whitespace-pre-wrap rounded-md bg-stone-100 px-2.5 py-1.5 text-sm text-stone-800 dark:bg-stone-900 dark:text-stone-200">{turn.question}</p>
			<ProgressList lines={turn.progress} active={active} />
			{turn.status === "skipped" ? (
				<p role="alert" className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
					<AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
					{m.ISSUE_SKIPPED[turn.reason as keyof typeof m.ISSUE_SKIPPED] ?? m.ISSUE_FAILED}
				</p>
			) : null}
			{turn.status === "failed" ? (
				<p role="alert" className="flex gap-2 rounded-md border border-rose-200 bg-rose-50 p-2 text-xs text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
					<XCircle className="h-4 w-4 shrink-0" aria-hidden />
					{turn.reason === "timeout" ? m.ISSUE_TIMED_OUT : m.ISSUE_FAILED}
				</p>
			) : null}
			{nothingRead ? (
				<p role="status" className="flex gap-2 rounded-md border border-sky-200 bg-sky-50 p-2 text-xs text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
					<AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
					{m.ISSUE_NOT_ENOUGH}
				</p>
			) : null}
			{turn.answer ? (
				<div className="space-y-2">
					<div className="flex items-center gap-2">
						<Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-300" aria-hidden />
						<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.ISSUE_ANSWER_TITLE}</h3>
						{turn.confidence ? <ConfidenceBadge confidence={turn.confidence} /> : null}
					</div>
					<Answer text={turn.answer} evidence={turn.evidence} />
				</div>
			) : null}
			{turn.evidence.length ? (
				<div className="space-y-1">
					<p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">{m.ISSUE_EVIDENCE_TITLE}</p>
					{!compact ? <p className="text-[11px] text-stone-500">{m.ISSUE_EVIDENCE_HINT}</p> : null}
					<ul className={`grid gap-1.5 ${compact ? "" : "sm:grid-cols-2"}`}>
						{turn.evidence.map((item) => (
							<EvidenceChip key={item.id} item={item} inWorkspace={inWorkspace} />
						))}
					</ul>
				</div>
			) : null}
			{!active ? <Sources sources={turn.sources} inWorkspace={inWorkspace} /> : null}
		</section>
	);
}

// ------------------------------------------------------------------ plan

function PlanEditor({ plan, onChange, onStart, onBack, busy }: { plan: IssuePlan; onChange: (p: IssuePlan) => void; onStart: () => void; onBack: () => void; busy: boolean }) {
	const m = getMessage();
	const [adding, setAdding] = useState("");
	const options = plan.knownApps.filter((a) => !plan.apps.includes(a));
	const add = (app: string) => {
		const v = app.trim();
		if (!v || plan.apps.includes(v) || plan.apps.length >= ISSUE_LIMITS.apps) return;
		onChange({ ...plan, apps: [...plan.apps, v] });
		setAdding("");
	};
	return (
		<div className="space-y-3 rounded-md border border-violet-200 bg-violet-50/40 p-3 dark:border-violet-900 dark:bg-violet-950/20" data-testid="issue-plan">
			<p className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.ISSUE_PLAN_TITLE}</p>
			<div className="space-y-1">
				<p className="text-xs font-medium text-stone-600 dark:text-stone-400">{m.ISSUE_PLAN_APPS}</p>
				<div className="flex flex-wrap items-center gap-1.5">
					{plan.apps.length ? (
						plan.apps.map((app) => (
							<span key={app} className="inline-flex items-center gap-1 rounded-full bg-white px-2 py-0.5 text-xs ring-1 ring-stone-200 dark:bg-stone-900 dark:ring-stone-700">
								{app}
								<button type="button" onClick={() => onChange({ ...plan, apps: plan.apps.filter((a) => a !== app) })} aria-label={m.ISSUE_PLAN_REMOVE_APP(app)} title={m.ISSUE_PLAN_REMOVE_APP(app)}>
									<X className="h-3 w-3" aria-hidden />
								</button>
							</span>
						))
					) : (
						<span className="text-xs text-stone-500">{m.ISSUE_PLAN_ALL_APPS}</span>
					)}
					{plan.apps.length < ISSUE_LIMITS.apps ? (
						<>
							<Input
								list="issue-known-apps"
								value={adding}
								onChange={(e) => setAdding(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") {
										e.preventDefault();
										add(adding);
									}
								}}
								onBlur={() => adding && options.includes(adding) && add(adding)}
								placeholder={m.ISSUE_PLAN_ADD_APP}
								aria-label={m.ISSUE_PLAN_ADD_APP}
								className="h-7 w-44 text-xs"
								maxLength={256}
							/>
							<datalist id="issue-known-apps">
								{options.map((a) => (
									<option key={a} value={a} />
								))}
							</datalist>
						</>
					) : null}
				</div>
				{plan.unmatched.length ? <p className="text-[11px] text-amber-700 dark:text-amber-300">{m.ISSUE_PLAN_UNMATCHED(plan.unmatched.join(", "))}</p> : null}
			</div>
			<div className="flex flex-wrap items-end gap-3">
				<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-400">
					{m.ISSUE_PLAN_FROM}
					<Input type="datetime-local" value={toLocalInput(plan.from)} onChange={(e) => fromLocalInput(e.target.value) && onChange({ ...plan, from: fromLocalInput(e.target.value)!, windowFrom: "custom" })} className="h-8 w-52 text-xs" />
				</label>
				<label className="flex flex-col gap-1 text-xs font-medium text-stone-600 dark:text-stone-400">
					{m.ISSUE_PLAN_TO}
					<Input type="datetime-local" value={toLocalInput(plan.to)} onChange={(e) => fromLocalInput(e.target.value) && onChange({ ...plan, to: fromLocalInput(e.target.value)!, windowFrom: "custom" })} className="h-8 w-52 text-xs" />
				</label>
			</div>
			{plan.windowFrom !== "custom" ? <p className="text-[11px] text-stone-500">{m.ISSUE_PLAN_WINDOW_GUESS(plan.windowFrom)}</p> : null}
			<p className="text-xs text-stone-600 dark:text-stone-400">
				{m.ISSUE_PLAN_FOCUS}: {plan.focus.length ? plan.focus.map((f: IssueFocus) => m.ISSUE_FOCUS_LABELS[f]).join(", ") : m.ISSUE_PLAN_ANYTHING}
			</p>
			<div className="flex flex-wrap gap-2">
				<Button type="button" size="sm" onClick={onStart} disabled={busy} className="gap-1.5">
					{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Search className="h-3.5 w-3.5" aria-hidden />}
					{m.ISSUE_START}
				</Button>
				<Button type="button" size="sm" variant="outline" onClick={onBack} disabled={busy}>
					{m.ISSUE_CHANGE_QUESTION}
				</Button>
			</div>
			<p className="text-[11px] text-stone-500">{m.ISSUE_READ_ONLY_NOTE}</p>
		</div>
	);
}

// ------------------------------------------------------------------ main

export default function InvestigateIssue({
	workspace,
	prefill,
	threadId: initialThread,
	compact = false,
	pagePath,
	onThread,
}: {
	workspace: IssueWorkspace | null;
	prefill?: IssuePrefill;
	threadId?: string | null;
	compact?: boolean;
	/** The full page this investigation lives on, for "copy link" and the recent list. */
	pagePath?: string;
	onThread?: (id: string | null) => void;
}) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const [question, setQuestion] = useState(prefill?.question ?? "");
	const [plan, setPlan] = useState<IssuePlan | null>(null);
	const [thread, setThread] = useState<IssueThreadView | null>(null);
	const [threadId, setThreadId] = useState<string | null>(initialThread ?? null);
	const [followUp, setFollowUp] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [recent, setRecent] = useState<IssueThreadSummary[] | null>(null);
	const pollRef = useRef<number | null>(null);

	const examples = workspace === "security" ? m.ISSUE_SECURITY_EXAMPLES : m.ISSUE_EXAMPLES;

	const loadThread = useCallback(async (id: string) => {
		try {
			const data = await alertsApi<{ investigation: IssueThreadView }>(`${API}/${encodeURIComponent(id)}`);
			setThread(data.investigation);
			setError(null);
			return data.investigation;
		} catch (err) {
			setError(errorText(err, m.ISSUE_LOAD_FAILED));
			return null;
		}
	}, [m.ISSUE_LOAD_FAILED]);

	const loadRecent = useCallback(async () => {
		if (compact) return;
		try {
			setRecent((await alertsApi<{ items: IssueThreadSummary[] }>(API)).items);
		} catch {
			setRecent([]);
		}
	}, [compact]);

	useEffect(() => {
		void loadRecent();
	}, [loadRecent]);

	useEffect(() => {
		if (initialThread) setThreadId(initialThread);
	}, [initialThread]);

	useEffect(() => {
		if (threadId) void loadThread(threadId);
		else setThread(null);
	}, [threadId, loadThread]);

	// Poll while a turn is working.
	const active = !!thread?.turns.some((t) => isTurnActive(t.status));
	useEffect(() => {
		if (!active || !threadId) return;
		pollRef.current = window.setInterval(() => {
			void loadThread(threadId).then((view) => {
				if (view && !view.turns.some((t) => isTurnActive(t.status))) void loadRecent();
			});
		}, POLL_MS);
		return () => {
			if (pollRef.current) window.clearInterval(pollRef.current);
		};
	}, [active, threadId, loadThread, loadRecent]);

	const choose = (id: string | null) => {
		setThreadId(id);
		setPlan(null);
		setError(null);
		onThread?.(id);
	};

	async function makePlan(event?: FormEvent) {
		event?.preventDefault();
		if (!question.trim()) return;
		setBusy(true);
		setError(null);
		try {
			const data = await alertsApi<{ plan: IssuePlan }>(`${API}/plan`, { method: "POST", body: JSON.stringify({ question, tzOffsetMinutes: new Date().getTimezoneOffset() }) });
			const next = { ...data.plan };
			if (prefill?.apps?.length) next.apps = prefill.apps.slice(0, ISSUE_LIMITS.apps);
			if (prefill?.from && prefill?.to) Object.assign(next, { from: prefill.from, to: prefill.to, windowFrom: "custom" });
			setPlan(next);
		} catch (err) {
			setError(errorText(err, m.ISSUE_ASK_FAILED));
		} finally {
			setBusy(false);
		}
	}

	async function start() {
		if (!plan) return;
		setBusy(true);
		setError(null);
		try {
			const data = await alertsApi<{ investigation: IssueThreadView }>(API, {
				method: "POST",
				body: JSON.stringify({ question, workspace, scope: { apps: plan.apps, from: plan.from, to: plan.to, focus: plan.focus } }),
			});
			setThread(data.investigation);
			setThreadId(data.investigation.id);
			onThread?.(data.investigation.id);
			setPlan(null);
			setQuestion("");
			void loadRecent();
		} catch (err) {
			setError(errorText(err, m.ISSUE_ASK_FAILED));
		} finally {
			setBusy(false);
		}
	}

	async function ask(event: FormEvent) {
		event.preventDefault();
		if (!thread || !followUp.trim()) return;
		setBusy(true);
		setError(null);
		try {
			const data = await alertsApi<{ investigation: IssueThreadView }>(`${API}/${encodeURIComponent(thread.id)}/turns`, { method: "POST", body: JSON.stringify({ question: followUp }) });
			setThread(data.investigation);
			setFollowUp("");
		} catch (err) {
			setError(errorText(err, m.ISSUE_ASK_FAILED));
		} finally {
			setBusy(false);
		}
	}

	async function share(shared: boolean) {
		if (!thread) return;
		try {
			const data = await alertsApi<{ investigation: IssueThreadView }>(`${API}/${encodeURIComponent(thread.id)}`, { method: "PATCH", body: JSON.stringify({ shared }) });
			setThread(data.investigation);
			void loadRecent();
		} catch (err) {
			toast.error(errorText(err, m.ISSUE_LOAD_FAILED));
		}
	}

	async function remove() {
		if (!thread) return;
		try {
			await alertsApi(`${API}/${encodeURIComponent(thread.id)}`, { method: "DELETE" });
			toast.success(m.ISSUE_DELETED);
			choose(null);
			void loadRecent();
		} catch (err) {
			toast.error(errorText(err, m.ISSUE_LOAD_FAILED));
		}
	}

	const link = thread && pagePath ? `${pagePath}?${new URLSearchParams({ id: thread.id }).toString()}` : null;

	return (
		<div className={compact ? "space-y-3" : "grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]"}>
			<div className="min-w-0 space-y-3">
				{!thread ? (
					plan ? (
						<>
							<p className="whitespace-pre-wrap rounded-md bg-stone-100 px-2.5 py-1.5 text-sm text-stone-800 dark:bg-stone-900 dark:text-stone-200">{question}</p>
							<PlanEditor plan={plan} onChange={setPlan} onStart={() => void start()} onBack={() => setPlan(null)} busy={busy} />
						</>
					) : (
						<form onSubmit={makePlan} className="space-y-2" data-testid="issue-ask">
							<Textarea
								value={question}
								onChange={(e) => setQuestion(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void makePlan();
								}}
								placeholder={m.ISSUE_PLACEHOLDER}
								aria-label={m.ISSUE_PAGE_TITLE}
								maxLength={ISSUE_LIMITS.questionChars}
								rows={compact ? 3 : 4}
							/>
							<div className="flex flex-wrap items-center gap-2">
								<Button type="submit" size="sm" disabled={busy || !question.trim()} className="gap-1.5">
									{busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Search className="h-3.5 w-3.5" aria-hidden />}
									{busy ? m.ISSUE_PLANNING : m.ISSUE_ASK}
								</Button>
								{!compact ? (
									<span className="flex flex-wrap items-center gap-1.5 text-xs text-stone-500">
										{m.ISSUE_EXAMPLES_LABEL}:
										{examples.map((ex) => (
											<button key={ex} type="button" className="rounded-full border border-stone-200 px-2 py-0.5 hover:bg-stone-100 dark:border-stone-800 dark:hover:bg-stone-900" onClick={() => setQuestion(ex)}>
												{ex}
											</button>
										))}
									</span>
								) : null}
							</div>
						</form>
					)
				) : (
					<>
						<div className="flex flex-wrap items-center gap-2">
							<h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-stone-900 dark:text-stone-100" title={thread.title}>
								{thread.title}
							</h2>
							{thread.mine ? (
								<Button type="button" size="sm" variant="outline" className="h-7 gap-1 text-xs" onClick={() => void share(!thread.shared)}>
									<Share2 className="h-3.5 w-3.5" aria-hidden />
									{thread.shared ? m.ISSUE_UNSHARE : m.ISSUE_SHARE}
								</Button>
							) : null}
							{link ? (
								<Button
									type="button"
									size="sm"
									variant="outline"
									className="h-7 gap-1 text-xs"
									onClick={() => {
										void navigator.clipboard?.writeText(`${window.location.origin}${link}`).then(() => toast.success(m.ISSUE_LINK_COPIED));
									}}
								>
									<Copy className="h-3.5 w-3.5" aria-hidden />
									{m.ISSUE_COPY_LINK}
								</Button>
							) : null}
							{thread.mine ? (
								<Button type="button" size="sm" variant="outline" className="h-7 w-7 p-0" onClick={() => void remove()} aria-label={m.ISSUE_DELETE} title={m.ISSUE_DELETE}>
									<Trash2 className="h-3.5 w-3.5" aria-hidden />
								</Button>
							) : null}
							<Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => choose(null)}>
								{m.ISSUE_NEW}
							</Button>
						</div>
						{thread.shared ? <p className="text-[11px] text-stone-500">{m.ISSUE_SHARED_NOTE}</p> : null}
						{thread.turns.map((turn) => (
							<TurnBlock key={turn.id} turn={turn} inWorkspace={inWorkspace} compact={compact} />
						))}
						{thread.canAsk && thread.turns.length < ISSUE_LIMITS.maxTurns ? (
							<form onSubmit={ask} className="flex items-center gap-2">
								<Input value={followUp} onChange={(e) => setFollowUp(e.target.value)} placeholder={m.ISSUE_FOLLOW_UP_PLACEHOLDER} aria-label={m.ISSUE_FOLLOW_UP_PLACEHOLDER} disabled={busy || active} maxLength={ISSUE_LIMITS.questionChars} className="h-9" />
								<Button type="submit" size="sm" disabled={busy || active || !followUp.trim()}>
									{m.ISSUE_FOLLOW_UP}
								</Button>
							</form>
						) : null}
					</>
				)}
				{error ? (
					<p role="alert" className="text-xs text-rose-700 dark:text-rose-300">
						{error}
					</p>
				) : null}
			</div>
			{!compact ? (
				<aside className="space-y-2">
					<p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">{m.ISSUE_RECENT}</p>
					{recent === null ? (
						<Loader2 className="h-4 w-4 animate-spin text-stone-400" aria-hidden />
					) : recent.length ? (
						<ul className="space-y-1">
							{recent.map((r) => (
								<li key={r.id}>
									<button
										type="button"
										onClick={() => choose(r.id)}
										className={`w-full rounded-md px-2 py-1.5 text-left text-xs hover:bg-stone-100 dark:hover:bg-stone-900 ${r.id === threadId ? "bg-stone-100 dark:bg-stone-900" : ""}`}
									>
										<span className="line-clamp-2 text-stone-800 dark:text-stone-200">{r.title}</span>
										<span className="mt-0.5 flex flex-wrap gap-1.5 text-[10px] text-stone-500">
											{formatDateTime(r.createdAt)} · {m.INVESTIGATE_STATUS_LABELS[r.status]}
											{r.shared ? <span>· {r.mine ? m.ISSUE_SHARED_BADGE : m.ISSUE_BY_SOMEONE_ELSE}</span> : null}
										</span>
									</button>
								</li>
							))}
						</ul>
					) : (
						<p className="text-xs text-stone-500">{m.ISSUE_RECENT_EMPTY}</p>
					)}
				</aside>
			) : null}
		</div>
	);
}
