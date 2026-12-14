"use client";

/**
 * SHIELD: investigation — Security → Investigate: one possible incident on
 * one screen. Opened from a detection, a case, a live-map node, an address, a
 * user, a host or an agent (?case=, ?ip=, ?network=, ?host=, ?user=,
 * ?agent=, with ?from= and ?to=), or empty: then it offers the subject search,
 * the plain-language investigator and the live attack stream to start from.
 *
 *   1. header: who / what / where, blocked or not, the AI verdict and its
 *      confidence, the time window
 *   2. one timeline across Edge, the app, the OS and host, sign-ins and AI
 *      agents, a chip per layer; each event opens its raw record and why
 *   3. the AI analyst: summary, ATT&CK stage, confirmed and suspected steps,
 *      the next steps as buttons (each an existing action a person presses)
 *   4. replay: the attack step by step, what each layer did, which caught it
 *
 * One read (/api/security/investigation), recorded as data access; asked again
 * when the project, the subject or the window changes. The route authorizes;
 * this only shows and asks.
 */

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Note, SubHeading, SURFACE } from "@/components/(playground)/command-center/frame/parts";
import AttackStory from "@/components/(playground)/cases/attack-story/attack-story";
import InvestigateIssue from "@/components/(playground)/investigate/investigate-issue";
import { TtlPicker } from "@/components/(playground)/security/command-center/respond";
import AttackStream from "@/components/(playground)/security/live/attack-stream";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { replayParam } from "@/lib/security/live/replay";
import {
	INVESTIGATION_API,
	INVESTIGATION_PATH,
	INVESTIGATION_WINDOW,
	LAYERS,
	SUBJECT_KINDS,
	type InvestigationView,
	type Layer,
	type RecommendedAction,
	type ReplayStep,
	type SubjectKind,
	type TimelineEvent,
} from "@/lib/security/investigation/shared";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { cx } from "@/utils/cx";
import { formatDateTime } from "@/utils/date";
import { actionKey, useInvestigationActions } from "./use-investigation-actions";

type Load = { state: "idle" } | { state: "loading" } | { state: "ready"; data: InvestigationView } | { state: "error"; status: number; message: string };

const WINDOW_PRESETS = [15, 60, 360, 720] as const;
const SEVERITY_COLOR = { high: "error", medium: "warning", low: "gray", info: "gray" } as const;
const OUTCOME_COLOR = { blocked: "success", allowed: "warning", seen: "gray", failed: "gray" } as const;
const CALL_COLOR = { malicious: "error", suspicious: "warning", benign: "success", unknown: "gray" } as const;
const BLOCKED_COLOR = { blocked: "success", partly: "warning", not_blocked: "error", nothing: "gray" } as const;

/** The subject the URL names, the first present in the route's order. */
export function subjectOf(params: URLSearchParams | null): { kind: SubjectKind; value: string } | null {
	if (!params) return null;
	const kind = SUBJECT_KINDS.find((k) => (params.get(k) ?? "").trim() !== "");
	return kind ? { kind, value: (params.get(kind) ?? "").trim() } : null;
}

/** The events a set of layer chips lets through. */
export function visibleEvents(events: TimelineEvent[], hidden: ReadonlySet<Layer>): TimelineEvent[] {
	return hidden.size ? events.filter((e) => !hidden.has(e.layer)) : events;
}

function SubjectForm({ initial }: { initial: { kind: SubjectKind; value: string } | null }) {
	const m = getMessage();
	const router = useRouter();
	const [kind, setKind] = useState<SubjectKind>(initial?.kind && initial.kind !== "case" ? initial.kind : "ip");
	const [value, setValue] = useState(initial?.kind === "case" ? "" : (initial?.value ?? ""));
	const submit = (e: FormEvent) => {
		e.preventDefault();
		const v = value.trim();
		if (v) router.push(`${INVESTIGATION_PATH}?${new URLSearchParams({ [kind]: v }).toString()}`);
	};
	return (
		<form onSubmit={submit} className="flex flex-wrap items-end gap-2" aria-label={m.INV_SEARCH_LABEL}>
			<label className="flex flex-col gap-1 text-xs text-tertiary">
				{m.INV_SEARCH_KIND}
				<select value={kind} onChange={(e) => setKind(e.target.value as SubjectKind)} className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary">
					{SUBJECT_KINDS.filter((k) => k !== "case").map((k) => (
						<option key={k} value={k}>
							{m.INV_SUBJECT_KINDS[k]}
						</option>
					))}
				</select>
			</label>
			<label className="flex min-w-56 flex-1 flex-col gap-1 text-xs text-tertiary">
				{m.INV_SEARCH_VALUE}
				<input value={value} onChange={(e) => setValue(e.target.value)} placeholder={m.INV_SEARCH_PLACEHOLDER[kind]} className="rounded-md border border-primary bg-bg-primary px-2 py-1 font-mono text-xs text-text-primary placeholder:text-tertiary placeholder:opacity-70" />
			</label>
			<Button type="submit" size="xs" color="primary" isDisabled={!value.trim()}>
				{m.INV_SEARCH_GO}
			</Button>
		</form>
	);
}

function WindowPicker({ view }: { view: InvestigationView }) {
	const m = getMessage();
	const router = useRouter();
	const pathname = usePathname();
	const params = useSearchParams();
	const span = Date.parse(view.window.to) - Date.parse(view.window.from);
	const go = (from: number, to: number) => {
		const next = new URLSearchParams(params?.toString() ?? "");
		next.set("from", new Date(from).toISOString());
		next.set("to", new Date(to).toISOString());
		router.push(`${pathname}?${next.toString()}`);
	};
	const toLocal = (iso: string) => {
		const d = new Date(iso);
		return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
	};
	const [from, setFrom] = useState(toLocal(view.window.from));
	const [to, setTo] = useState(toLocal(view.window.to));
	useEffect(() => {
		setFrom(toLocal(view.window.from));
		setTo(toLocal(view.window.to));
	}, [view.window.from, view.window.to]);
	const custom = (e: FormEvent) => {
		e.preventDefault();
		const f = Date.parse(from);
		const t = Date.parse(to);
		if (Number.isFinite(f) && Number.isFinite(t) && f < t && t - f <= INVESTIGATION_WINDOW.maxMs) go(f, t);
	};
	return (
		<div className="flex flex-wrap items-center gap-2" role="group" aria-label={m.INV_WINDOW_LABEL}>
			<span className="text-xs text-tertiary">{m.INV_WINDOW_LABEL}</span>
			{WINDOW_PRESETS.map((min) => (
				<Button key={min} size="xs" color={Math.abs(span - min * 60_000) < 30_000 ? "primary" : "tertiary"} onPress={() => go(Date.parse(view.window.to) - min * 60_000, Date.parse(view.window.to))}>
					{m.INV_WINDOW_PRESET(min)}
				</Button>
			))}
			<form onSubmit={custom} className="flex flex-wrap items-center gap-1">
				<input type="datetime-local" aria-label={m.INV_WINDOW_FROM} value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-md border border-primary bg-bg-primary px-1 py-0.5 text-xs text-text-primary" />
				<input type="datetime-local" aria-label={m.INV_WINDOW_TO} value={to} onChange={(e) => setTo(e.target.value)} className="rounded-md border border-primary bg-bg-primary px-1 py-0.5 text-xs text-text-primary" />
				<Button type="submit" size="xs" color="secondary">
					{m.INV_WINDOW_APPLY}
				</Button>
			</form>
		</div>
	);
}

function Header({ view }: { view: InvestigationView }) {
	const m = getMessage();
	const router = useRouter();
	const v = view.verdict;
	return (
		<section className={cx(SURFACE, "flex flex-col gap-3 p-3 lg:p-4")}>
			<div className="flex flex-wrap items-center gap-2">
				<button type="button" onClick={() => router.back()} className="inline-flex items-center text-xs font-medium text-brand-secondary hover:underline">
					<ChevronLeft className="size-3" aria-hidden />
					{m.INV_BACK}
				</button>
				<span className="text-xs text-tertiary">/</span>
				<span className="text-xs text-tertiary">{m.INV_SUBJECT_KINDS[view.subject.kind]}</span>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<h2 className="break-all font-mono text-base font-semibold text-text-primary">{view.label}</h2>
				<Badge type="pill-color" size="sm" color={BLOCKED_COLOR[view.blocked.state]}>
					{m.INV_BLOCKED_STATE[view.blocked.state](view.blocked.stopped, view.blocked.through)}
				</Badge>
				<Badge type="pill-color" size="sm" color={CALL_COLOR[v.call]}>
					{m.INV_CALL[v.call]}
				</Badge>
				{v.confidence ? (
					<Badge type="color" size="sm" color="gray">
						{m.INV_CONFIDENCE(m.INV_CONFIDENCE_LABELS[v.confidence], v.by)}
					</Badge>
				) : null}
				{view.case ? (
					<Link href={`/cases?case=${encodeURIComponent(view.case.id)}`} className="text-xs font-medium text-brand-secondary hover:underline">
						{m.INV_OPEN_CASE_PAGE}
					</Link>
				) : null}
			</div>
			<p className="text-xs text-secondary">{m.INV_WHERE(view.where.apps, view.where.hosts)}</p>
			<WindowPicker view={view} />
		</section>
	);
}

function LayerChips({ view, hidden, onToggle }: { view: InvestigationView; hidden: ReadonlySet<Layer>; onToggle: (l: Layer) => void }) {
	const m = getMessage();
	return (
		<div className="flex flex-wrap gap-2" role="group" aria-label={m.INV_LAYERS_LABEL}>
			{LAYERS.map((layer) => {
				const s = view.layers[layer];
				const usable = s.state === "ok";
				const on = usable && !hidden.has(layer);
				return (
					<button
						key={layer}
						type="button"
						disabled={!usable}
						aria-pressed={on}
						title={m.INV_LAYER_STATE[s.state]}
						onClick={() => onToggle(layer)}
						className={cx(
							"rounded-full border px-2.5 py-1 text-xs",
							on ? "border-brand bg-brand-primary text-brand-secondary" : "border-secondary bg-bg-primary text-tertiary",
							!usable && "cursor-not-allowed opacity-60"
						)}
					>
						{m.INV_LAYER_LABELS[layer]} · {usable ? s.count.toLocaleString() : m.INV_LAYER_STATE_SHORT[s.state]}
					</button>
				);
			})}
		</div>
	);
}

function EventRow({ e, active, onOpen }: { e: TimelineEvent; active: boolean; onOpen: (e: TimelineEvent) => void }) {
	const m = getMessage();
	return (
		<li className={cx("border-t border-secondary first:border-t-0", active && "bg-bg-secondary")} data-event={e.id}>
			<button type="button" onClick={() => onOpen(e)} className="flex w-full flex-col gap-0.5 px-1 py-1.5 text-left text-xs focus:outline-hidden focus-visible:bg-bg-secondary">
				<span className="flex flex-wrap items-center gap-2">
					<time dateTime={e.at} className="tabular-nums text-tertiary">
						{formatDateTime(e.at)}
					</time>
					<span className="font-medium text-secondary">{m.INV_LAYER_LABELS[e.layer]}</span>
					<Badge type="color" size="sm" color={SEVERITY_COLOR[e.severity]}>
						{m.INV_SEVERITY[e.severity]}
					</Badge>
					<Badge type="color" size="sm" color={OUTCOME_COLOR[e.outcome]}>
						{m.INV_OUTCOME[e.outcome]}
					</Badge>
					{e.stage ? <span className="text-tertiary">{m.ATTACK_STORY_STAGE_LABELS[e.stage]}</span> : null}
				</span>
				<span className="break-all text-text-primary">{e.title}</span>
				<span className="text-secondary">{e.why}</span>
			</button>
		</li>
	);
}

function EventPanel({ event, onClose, onReplay }: { event: TimelineEvent | null; onClose: () => void; onReplay: (e: TimelineEvent) => void }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const href = event?.link ? inWorkspace(event.link.href) : null;
	return (
		<Sheet open={!!event} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-xl" data-testid="investigation-event-panel">
				<SheetHeader>
					<SheetTitle>{event ? m.INV_LAYER_LABELS[event.layer] : m.INV_PANEL_TITLE}</SheetTitle>
					{event ? <SheetDescription>{formatDateTime(event.at)}</SheetDescription> : null}
				</SheetHeader>
				{event ? (
					<div className="mt-4 flex flex-col gap-3 text-sm">
						<p className="break-all font-medium text-text-primary">{event.title}</p>
						<div className="flex flex-col gap-1">
							<SubHeading>{m.INV_PANEL_WHY}</SubHeading>
							<p className="text-secondary">{event.why}</p>
						</div>
						<div className="flex flex-col gap-1">
							<SubHeading>{m.INV_PANEL_RAW}</SubHeading>
							<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
								{Object.entries(event.raw).map(([k, v]) => (
									<div key={k} className="contents">
										<dt className="text-tertiary">{m.INV_RAW_FIELDS[k] ?? k}</dt>
										<dd className="wrap-break-word font-mono text-text-primary">{String(v)}</dd>
									</div>
								))}
							</dl>
							<p className="text-[11px] text-quaternary">{m.INV_PANEL_MASKED}</p>
						</div>
						<div className="flex flex-wrap gap-2">
							{href ? (
								<Link href={href} className="text-xs font-medium text-brand-secondary hover:underline">
									{m.INV_OPEN_RECORD[event.link!.kind]}
								</Link>
							) : null}
							<button type="button" className="text-xs font-medium text-brand-secondary hover:underline" onClick={() => onReplay(event)}>
								{m.INV_SHOW_IN_REPLAY}
							</button>
						</div>
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}

function actionLabel(a: RecommendedAction): string {
	const m = getMessage();
	switch (a.id) {
		case "block_everywhere":
			return m.INV_ACTION_BLOCK_EVERYWHERE(a.target);
		case "block_network":
			return m.INV_ACTION_BLOCK_NETWORK(a.target);
		case "host_action":
			return m.INV_ACTION_HOST(m.HA_ACTION_LABELS[a.kind] ?? a.kind, a.name, a.host);
		case "contain_agent":
			return m.INV_ACTION_CONTAIN_AGENT(a.name);
		case "open_case":
			return m.INV_ACTION_OPEN_CASE;
		case "investigate_case":
			return m.INV_ACTION_INVESTIGATE_CASE;
		case "build_story":
			return m.INV_ACTION_BUILD_STORY;
		case "close_case":
			return m.INV_ACTION_CLOSE_CASE;
	}
}

const DESTRUCTIVE = new Set(["block_everywhere", "block_network", "host_action", "contain_agent", "close_case"]);

function AnalystPanel({ view, onOpenRef, refresh }: { view: InvestigationView; onOpenRef: (ref: string) => void; refresh: () => void }) {
	const m = getMessage();
	const v = view.verdict;
	const { act, busy } = useInvestigationActions(refresh);
	const [ttl, setTtl] = useState(60);
	const confirmed = v.steps.filter((s) => s.certainty === "confirmed");
	const suspected = v.steps.filter((s) => s.certainty === "suspected");
	const needsTtl = view.actions.some((a) => a.id === "block_everywhere" || a.id === "block_network" || a.id === "host_action");
	const steps = (list: typeof v.steps, title: string) =>
		list.length ? (
			<div className="flex flex-col gap-1">
				<SubHeading>{title}</SubHeading>
				<ul className="flex flex-col gap-1.5">
					{list.map((s) => (
						<li key={`${s.stage}:${s.at}`} className="text-xs">
							<span className="font-medium text-text-primary">{m.ATTACK_STORY_STAGE_LABELS[s.stage]}</span>
							<span className="text-tertiary">
								{" "}
								· {s.tactic.name} · {s.technique.id} {s.technique.name} · {m.INV_CONFIDENCE_LABELS[s.confidence]}
							</span>
							<p className="text-secondary">{s.narrative}</p>
							<span className="flex flex-wrap gap-1">
								{s.refs.slice(0, 6).map((ref, i) => (
									<button key={ref} type="button" className="text-[11px] text-brand-secondary hover:underline" onClick={() => onOpenRef(ref)}>
										{m.INV_STEP_RECORD(i + 1)}
									</button>
								))}
							</span>
						</li>
					))}
				</ul>
			</div>
		) : null;
	return (
		<section className={cx(SURFACE, "flex flex-col gap-3 p-3 lg:p-4")} aria-label={m.INV_ANALYST_TITLE}>
			<SubHeading>{m.INV_ANALYST_TITLE}</SubHeading>
			<p className="text-sm text-text-primary">{v.summary}</p>
			<p className="text-xs text-tertiary">{v.by === "ai" ? m.INV_BY_AI : m.INV_BY_RECORDS}</p>
			{v.stage ? <p className="text-xs text-secondary">{m.INV_STAGE(m.ATTACK_STORY_STAGE_LABELS[v.stage], v.tactic ? `${v.tactic.id} ${v.tactic.name}` : "")}</p> : null}
			{steps(confirmed, m.INV_CONFIRMED)}
			{steps(suspected, m.INV_SUSPECTED)}
			<div className="flex flex-col gap-2">
				<SubHeading>{m.INV_NEXT_TITLE}</SubHeading>
				{view.actions.length === 0 ? <Note>{m.INV_NEXT_NONE}</Note> : null}
				{needsTtl ? <TtlPicker ttl={ttl} onTtl={setTtl} /> : null}
				<div className="flex flex-wrap gap-2">
					{view.actions.map((a) => {
						const key = actionKey(a);
						return (
							<Button key={key} size="xs" color={DESTRUCTIVE.has(a.id) ? "primary-destructive" : "secondary"} isLoading={busy === key} isDisabled={!!busy} onPress={() => void act(a, ttl)}>
								{actionLabel(a)}
							</Button>
						);
					})}
				</div>
				<p className="text-[11px] text-quaternary">{m.INV_NEXT_NOTE}</p>
			</div>
		</section>
	);
}

function Replay({ view, index, onIndex, onOpen }: { view: InvestigationView; index: number; onIndex: (i: number) => void; onOpen: (id: string) => void }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const steps = view.replay;
	const [playing, setPlaying] = useState(false);
	useEffect(() => {
		if (!playing) return;
		if (index >= steps.length - 1) {
			setPlaying(false);
			return;
		}
		const t = setTimeout(() => onIndex(index + 1), 1500);
		return () => clearTimeout(t);
	}, [playing, index, steps.length, onIndex]);
	const step: ReplayStep | undefined = steps[index];
	const from = Date.parse(view.window.from);
	const to = Date.parse(view.window.to);
	const liveHref = inWorkspace(`/security/live?${new URLSearchParams({ replay: replayParam({ from, to }) }).toString()}`);
	return (
		<section className={cx(SURFACE, "flex flex-col gap-3 p-3 lg:p-4")} aria-label={m.INV_REPLAY_TITLE}>
			<div className="flex flex-wrap items-center gap-2">
				<SubHeading>{m.INV_REPLAY_TITLE}</SubHeading>
				{liveHref ? (
					<Link href={liveHref} className="ml-auto text-xs font-medium text-brand-secondary hover:underline">
						{m.INV_REPLAY_LIVE_MAP}
					</Link>
				) : null}
			</div>
			{!steps.length ? (
				<Note>{m.INV_REPLAY_EMPTY}</Note>
			) : (
				<>
					<div className="flex flex-wrap items-center gap-2">
						<Button size="xs" color="secondary" aria-label={m.INV_REPLAY_PREV} isDisabled={index <= 0} onPress={() => onIndex(Math.max(0, index - 1))}>
							<ChevronLeft className="size-3" aria-hidden />
						</Button>
						<Button size="xs" color="secondary" aria-label={playing ? m.INV_REPLAY_PAUSE : m.INV_REPLAY_PLAY} onPress={() => setPlaying((p) => !p)}>
							{playing ? <Pause className="size-3" aria-hidden /> : <Play className="size-3" aria-hidden />}
						</Button>
						<Button size="xs" color="secondary" aria-label={m.INV_REPLAY_NEXT} isDisabled={index >= steps.length - 1} onPress={() => onIndex(Math.min(steps.length - 1, index + 1))}>
							<ChevronRight className="size-3" aria-hidden />
						</Button>
						<input type="range" min={0} max={steps.length - 1} value={index} onChange={(e) => onIndex(Number(e.target.value))} aria-label={m.INV_REPLAY_POSITION} className="min-w-40 flex-1" />
						<span className="text-xs tabular-nums text-tertiary">{m.INV_REPLAY_COUNTER(index + 1, steps.length)}</span>
					</div>
					{step ? (
						<div className="flex flex-col gap-2 rounded-lg bg-bg-secondary p-3">
							<div className="flex flex-wrap items-center gap-2 text-xs">
								<time dateTime={step.at} className="tabular-nums text-tertiary">
									{formatDateTime(step.at)}
								</time>
								{step.stage ? <span className="font-medium text-secondary">{m.ATTACK_STORY_STAGE_LABELS[step.stage]}</span> : null}
								<Badge type="pill-color" size="sm" color={step.caughtBy ? "success" : step.missed ? "error" : "gray"}>
									{step.caughtBy ? m.INV_REPLAY_CAUGHT(m.INV_LAYER_LABELS[step.caughtBy]) : step.missed ? m.INV_REPLAY_MISSED : m.INV_REPLAY_PASSED}
								</Badge>
							</div>
							<p className="break-all text-sm text-text-primary">{step.title}</p>
							<ol className="flex flex-col gap-1">
								{step.layers.map((l) => (
									<li key={l.eventId} className="flex flex-wrap items-center gap-2 text-xs">
										<span className="w-20 shrink-0 font-medium text-secondary">{m.INV_LAYER_LABELS[l.layer]}</span>
										<Badge type="color" size="sm" color={OUTCOME_COLOR[l.outcome]}>
											{m.INV_OUTCOME[l.outcome]}
										</Badge>
										<button type="button" className="break-all text-left text-brand-secondary hover:underline" onClick={() => onOpen(l.eventId)}>
											{l.label}
										</button>
									</li>
								))}
							</ol>
						</div>
					) : null}
				</>
			)}
		</section>
	);
}

const isoOrUndefined = (v: string | null | undefined) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined);

function Start({ subject }: { subject: { kind: SubjectKind; value: string } | null }) {
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	// The plain-language investigator keeps its links: ?q=, ?apps=, ?from=, ?to= prefill it, ?id= opens one investigation.
	const q = (params?.get("q") ?? "").slice(0, 2_000);
	const apps = (params?.get("apps") ?? "")
		.split(",")
		.map((a) => a.trim())
		.filter(Boolean)
		.slice(0, 5);
	return (
		<div className="flex flex-col gap-3">
			<section className={cx(SURFACE, "flex flex-col gap-2 p-3 lg:p-4")}>
				<SubHeading>{m.INV_START_TITLE}</SubHeading>
				<p className="text-xs text-secondary">{m.INV_START_HINT}</p>
				<SubjectForm initial={subject} />
			</section>
			<section className={cx(SURFACE, "flex flex-col gap-2 p-3 lg:p-4")}>
				<SubHeading>{m.INV_DESCRIBE_TITLE}</SubHeading>
				<InvestigateIssue
					key={`${q}|${apps.join(",")}`}
					workspace="security"
					pagePath={INVESTIGATION_PATH}
					threadId={params?.get("id") ?? null}
					prefill={{ question: q, apps, from: isoOrUndefined(params?.get("from")), to: isoOrUndefined(params?.get("to")) }}
					onThread={(next) => router.replace(next ? `${INVESTIGATION_PATH}?${new URLSearchParams({ id: next }).toString()}` : INVESTIGATION_PATH, { scroll: false })}
				/>
			</section>
			<section className="flex flex-col gap-2">
				<SubHeading>{m.INV_STREAM_TITLE}</SubHeading>
				<AttackStream />
			</section>
		</div>
	);
}

export default function InvestigationScreen() {
	const m = getMessage();
	const params = useSearchParams();
	const subject = subjectOf(params);
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const query = useMemo(() => {
		if (!subject) return null;
		const q = new URLSearchParams({ [subject.kind]: subject.value });
		for (const k of ["from", "to"]) {
			const v = params?.get(k);
			if (v) q.set(k, v);
		}
		return q.toString();
	}, [subject?.kind, subject?.value, params]); // eslint-disable-line react-hooks/exhaustive-deps

	if (!project?.id) return <Note>{m.INV_NO_PROJECT}</Note>;
	if (!subject) return <Start subject={null} />;

	return (
		<div className="flex flex-col gap-3">
			<section className={cx(SURFACE, "p-3 lg:p-4")}>
				<SubjectForm key={query ?? ""} initial={subject} />
			</section>
			<InvestigationBody query={query} />
		</div>
	);
}

/**
 * SHIELD: security event page — one subject's investigation (the timeline
 * across layers, the analyst and the replay) for a query such as
 * "ip=…&from=…&to=…". The Investigate screen shows it under its subject form;
 * a security event's page shows it for the event's client.
 */
export function InvestigationBody({ query }: { query: string | null }) {
	const m = getMessage();
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const configs = useRootStore(getDatabaseConfigList) as { id: string; isCurrent?: boolean }[] | undefined;
	const configId = Array.isArray(configs) ? (configs.find((c) => c.isCurrent)?.id ?? null) : null;
	const projectId = project?.id ?? null;
	const [load, setLoad] = useState<Load>({ state: "idle" });
	const [tick, setTick] = useState(0);
	const [hidden, setHidden] = useState<Set<Layer>>(new Set());
	const [open, setOpen] = useState<TimelineEvent | null>(null);
	const [replayAt, setReplayAt] = useState(0);
	const listRef = useRef<HTMLOListElement | null>(null);
	const refresh = useCallback(() => setTick((t) => t + 1), []);

	useEffect(() => {
		if (!query || !projectId) {
			setLoad({ state: "idle" });
			return;
		}
		let live = true;
		setLoad((l) => (l.state === "ready" ? l : { state: "loading" }));
		fetch(`${INVESTIGATION_API}?${query}`, { headers: getRequestHeaders(), cache: "no-store" })
			.then(async (res) => {
				const body = (await res.json().catch(() => ({}))) as { data?: InvestigationView; err?: string };
				if (!live) return;
				if (!res.ok || !body.data) setLoad({ state: "error", status: res.status, message: body.err ?? m.INV_LOAD_FAILED });
				else setLoad({ state: "ready", data: body.data });
			})
			.catch(() => live && setLoad({ state: "error", status: 0, message: m.INV_LOAD_FAILED }));
		return () => {
			live = false;
		};
	}, [query, projectId, configId, tick, m]);
	useEffect(() => {
		setHidden(new Set());
		setReplayAt(0);
		setOpen(null);
	}, [query]);

	const data = load.state === "ready" ? load.data : null;
	const events = useMemo(() => (data ? visibleEvents(data.events, hidden) : []), [data, hidden]);
	const activeIds = useMemo(() => new Set(data?.replay[replayAt]?.eventIds ?? []), [data, replayAt]);
	const byId = useMemo(() => new Map((data?.events ?? []).map((e) => [e.id, e])), [data]);
	const openId = useCallback((id: string) => setOpen(byId.get(id) ?? null), [byId]);
	const toReplay = useCallback(
		(e: TimelineEvent) => {
			const i = data?.replay.findIndex((s) => s.eventIds.includes(e.id)) ?? -1;
			if (i >= 0) setReplayAt(i);
			setOpen(null);
		},
		[data]
	);
	// The replay's step is kept in view on the timeline.
	useEffect(() => {
		const first = data?.replay[replayAt]?.eventIds[0];
		if (!first || !listRef.current) return;
		const el = listRef.current.querySelector(`[data-event="${CSS.escape(first)}"]`);
		if (el && "scrollIntoView" in el) (el as HTMLElement).scrollIntoView({ block: "nearest" });
	}, [data, replayAt]);

	if (!projectId) return <Note>{m.INV_NO_PROJECT}</Note>;

	return (
		<div className="flex flex-col gap-3">
			{load.state === "loading" ? <div className="h-64 animate-pulse rounded-xl bg-bg-tertiary" aria-busy /> : null}
			{load.state === "error" ? (
				<div role="alert" className="flex items-center gap-2 rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
					<span>{load.message}</span>
					{load.status >= 500 || load.status === 0 ? (
						<Button size="xs" color="secondary" onPress={refresh}>
							{m.INV_RETRY}
						</Button>
					) : null}
				</div>
			) : null}
			{data ? (
				<>
					<Header view={data} />
					<div className="grid grid-cols-1 gap-3 xl:grid-cols-5">
						<section className={cx(SURFACE, "flex flex-col gap-2 p-3 lg:p-4 xl:col-span-3")} aria-label={m.INV_TIMELINE_TITLE}>
							<SubHeading>{m.INV_TIMELINE_TITLE}</SubHeading>
							<LayerChips view={data} hidden={hidden} onToggle={(l) => setHidden((h) => (h.has(l) ? new Set([...h].filter((x) => x !== l)) : new Set([...h, l])))} />
							{data.truncated ? <Note tone="warning">{m.INV_TRUNCATED}</Note> : null}
							{LAYERS.some((l) => data.layers[l].state === "failed") ? <Note tone="warning">{m.INV_PARTIAL}</Note> : null}
							{events.length === 0 ? (
								<Note>{data.events.length ? m.INV_TIMELINE_FILTERED : m.INV_TIMELINE_EMPTY}</Note>
							) : (
								<ol ref={listRef} className="flex max-h-[70vh] flex-col overflow-y-auto">
									{events.map((e) => (
										<EventRow key={e.id} e={e} active={activeIds.has(e.id)} onOpen={setOpen} />
									))}
								</ol>
							)}
						</section>
						<div className="flex flex-col gap-3 xl:col-span-2">
							<AnalystPanel view={data} onOpenRef={openId} refresh={refresh} />
							<Replay view={data} index={Math.min(replayAt, Math.max(0, data.replay.length - 1))} onIndex={setReplayAt} onOpen={openId} />
						</div>
					</div>
					{data.case ? (
						<details className={cx(SURFACE, "p-3 lg:p-4")}>
							<summary className="cursor-pointer text-sm font-medium text-text-primary">{m.INV_CASE_STORY}</summary>
							<div className="mt-3">
								<AttackStory caseId={data.case.id} />
							</div>
						</details>
					) : null}
					<p className="text-[11px] text-quaternary">{m.INV_LIMITS}</p>
					<EventPanel event={open} onClose={() => setOpen(null)} onReplay={toReplay} />
				</>
			) : null}
		</div>
	);
}
