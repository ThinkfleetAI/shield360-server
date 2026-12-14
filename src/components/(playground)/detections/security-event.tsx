"use client";

/**
 * SHIELD: security event replay — Monitor → Detections → one runtime
 * protection or AI security event: what happened in plain words, why it was
 * flagged, where in the code, the app and environment, the actions (open the
 * app, change the rule's mode, block the client, open a case) and "How it
 * happened". Presentation only: the route decides what the caller may read,
 * and each action's own route decides whether they may take it.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useScopeKey } from "@/components/(playground)/alerts/parts";
import EdgeBlockButton from "@/components/(playground)/detections/edge-block-button";
import EventReplay from "@/components/(playground)/detections/event-replay";
// SHIELD: content capture — what Edge captured of the request, under its steps.
import CapturedContentsView from "@/components/(playground)/detections/captured-contents";
import { Button } from "@/components/ui/button";
// SHIELD: Rex panel — ask about this event beside the page.
import AskRexButton from "@/components/(playground)/rex-panel/ask-rex-button";
import getMessage from "@/constants/messages";
import { appSecurityHref } from "@/lib/application-security/shared";
import { runtimeTraceHref } from "@/lib/security/runtime-events/shared";
import { AI_CHECK_MESSAGE_KEYS, type SecurityEventReplay } from "@/lib/security/event-replay/shared";
import { attackLabel, checkLabel, eventSummary, isEnforced, requestPlayerSteps, sessionPlayerSteps, whereOf } from "@/lib/security/event-replay/view";
import { wafRaspAppLink } from "@/lib/security/waf-rasp-links";
// SHIELD: behavior profiles.
import BehaviorEventActions from "@/components/(playground)/security/rasp/behavior-event-actions";
import { cn } from "@/lib/utils";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
// SHIELD: security drill-down — every step and every request of the session opens its raw record.
import { traceLogsHref } from "@/lib/platform/logs/links";
import { actorInvestigationHref } from "@/lib/security/drill/record-links";
import type { ReplayStep, SessionRequest } from "@/lib/security/event-replay/shared";
// SHIELD: security event page — an Edge event's details, the request's logs and the client's activity across every layer.
import { useRouter } from "next/navigation";
import { EdgePanel, useRuleCatalog, type EdgeFilter } from "@/components/(playground)/detections/edge-report";
import { InvestigationBody } from "@/components/(playground)/security/investigation/investigation-screen";
import { investigationHref } from "@/lib/security/investigation/shared";
import { SESSION_AROUND_MS } from "@/lib/security/event-replay/shared";

type Load = { state: "loading" | "ok" | "error" | "denied" | "missing" | "invalid"; data: SecurityEventReplay | null; error?: string };

const SECTION = "flex flex-col gap-2 rounded-sm border border-stone-200 p-4 dark:border-stone-800";
const HEADING = "text-sm font-semibold text-stone-900 dark:text-stone-100";
const MUTED = "text-sm text-stone-500 dark:text-stone-400";
const LINK = "text-sky-700 hover:underline dark:text-sky-400";
const BADGE = "inline-flex whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[11px] font-medium";
const TONE = {
	stop: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300",
	ok: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-300",
	neutral: "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
};
const TAB = "px-3 py-1.5 text-sm font-medium border-b-2 -mb-px";
const TAB_ON = "border-stone-900 text-stone-900 dark:border-stone-100 dark:text-stone-100";
const TAB_OFF = "border-transparent text-stone-500 hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-200";

const stamp = (iso: string) => {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
};

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="grid grid-cols-1 gap-0.5 py-1 sm:grid-cols-[11rem_1fr] sm:gap-3">
			<dt className="text-xs text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="min-w-0 wrap-break-word text-sm text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

function Value({ value, mono = false }: { value: string; mono?: boolean }) {
	const m = getMessage();
	if (!value) return <span className="text-stone-400 dark:text-stone-500">{m.SECURITY_EVENT_NOT_REPORTED}</span>;
	return <span className={mono ? "font-mono text-xs" : undefined}>{value}</span>;
}

function useSecurityEvent(id: string, search: string, scopeKey: string | null) {
	const [load, setLoad] = useState<Load>({ state: "loading", data: null });
	const seq = useRef(0);
	const fetchEvent = useCallback(async () => {
		const mine = ++seq.current;
		setLoad({ state: "loading", data: null });
		let next: Load;
		try {
			const res = await fetch(`/api/app-security/events/${encodeURIComponent(id)}?${search}`, { headers: getRequestHeaders(), cache: "no-store" });
			const json = await res.json().catch(() => ({}));
			if (res.ok && json.data) next = { state: "ok", data: json.data };
			else if (res.status === 401 || res.status === 403) next = { state: "denied", data: null, error: json.err };
			else if (res.status === 404) next = { state: "missing", data: null, error: json.err };
			else if (res.status === 400) next = { state: "invalid", data: null, error: json.err };
			else next = { state: "error", data: null, error: json.err };
		} catch {
			next = { state: "error", data: null };
		}
		if (mine === seq.current) setLoad(next);
	}, [id, search]);
	// Read once the environment is known, and again when it changes.
	useEffect(() => {
		if (scopeKey !== null) void fetchEvent();
	}, [fetchEvent, scopeKey]);
	return { load, retry: fetchEvent };
}

function OpenCaseButton({ data }: { data: SecurityEventReplay }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	const [opened, setOpened] = useState(false);
	// SHIELD: security drill-down — the case just opened, not the whole list.
	const [caseId, setCaseId] = useState<string | null>(null);
	const { event } = data;
	const open = async () => {
		setBusy(true);
		try {
			const res = await fetch("/api/cases", {
				method: "POST",
				headers: { ...getRequestHeaders(), "Content-Type": "application/json" },
				body: JSON.stringify({
					title: m.SECURITY_EVENT_CASE_TITLE(eventSummary(event, m)),
					description: m.SECURITY_EVENT_CASE_DESCRIPTION(m.SECURITY_EVENT_SOURCE_LABELS[event.source], event.eventId, event.occurredAt, whereOf(event)),
					severity: isEnforced(event) ? "medium" : "high",
				}),
			});
			const json = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(json.err || m.OPERATION_FAILED);
			const created = json?.data?.cases?.[0]?.id;
			setCaseId(typeof created === "string" ? created : null);
			setOpened(true);
			toast.success(m.SECURITY_EVENT_CASE_OPENED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setBusy(false);
		}
	};
	return opened ? (
		<Button size="sm" variant="outline" asChild>
			<Link href={caseId ? `/cases?case=${encodeURIComponent(caseId)}` : "/cases"}>{m.SECURITY_EVENT_OPEN_CASES}</Link>
		</Button>
	) : (
		<Button size="sm" variant="outline" disabled={busy} onClick={open}>
			{m.SECURITY_EVENT_OPEN_CASE}
		</Button>
	);
}

function Replay({ data }: { data: SecurityEventReplay }) {
	const m = getMessage();
	const [tab, setTab] = useState<"request" | "session">("request");
	const requestSteps = useMemo(() => requestPlayerSteps(data, m), [data, m]);
	const session = data.session && "requests" in data.session ? data.session : null;
	const sessionSteps = useMemo(() => (session ? sessionPlayerSteps(session.requests, m) : []), [session, m]);
	// SHIELD: content capture — Edge's request and response steps, with what was captured of them.
	const captureFor = useMemo(() => {
		const out = new Map<string, { requestId: string; side: "request" | "response" }>();
		for (const step of data.request.steps) {
			if (!step.requestId) continue;
			if (step.kind === "edge_request") out.set(step.id, { requestId: step.requestId, side: "request" });
			if (step.kind === "edge_response") out.set(step.id, { requestId: step.requestId, side: "response" });
		}
		return out;
	}, [data.request.steps]);
	const detailFor = data.capturesContent
		? (stepId: string) => {
				const at = captureFor.get(stepId);
				if (!at) return null;
				const contents = data.captures?.[at.requestId];
				return contents ? <CapturedContentsView contents={contents} side={at.side} /> : <p className="text-xs text-stone-500 dark:text-stone-400">{m.CAPTURED_CONTENTS_STEP_NONE}</p>;
			}
		: undefined;
	const notes = [
		data.request.link === "exact" ? m.SECURITY_EVENT_LINK_EXACT : data.request.link === "best_effort" ? m.SECURITY_EVENT_LINK_BEST_EFFORT : m.SECURITY_EVENT_LINK_NONE,
		data.hidden.includes("edge") ? m.SECURITY_EVENT_HIDDEN_EDGE : "",
		data.hidden.includes("spans") ? m.SECURITY_EVENT_HIDDEN_SPANS : "",
		data.partial ? m.SECURITY_EVENT_PARTIAL : "",
	].filter(Boolean);

	return (
		<section className={SECTION} aria-labelledby="replay-title" data-testid="security-event-replay">
			<h2 id="replay-title" className={HEADING}>
				{m.SECURITY_EVENT_REPLAY_TITLE}
			</h2>
			<p className={MUTED}>{m.SECURITY_EVENT_REPLAY_PURPOSE}</p>
			<div role="tablist" className="flex gap-2 border-b border-stone-200 dark:border-stone-800">
				{(["request", "session"] as const).map((t) => (
					<button key={t} type="button" role="tab" aria-selected={tab === t} className={cn(TAB, tab === t ? TAB_ON : TAB_OFF)} onClick={() => setTab(t)}>
						{m.SECURITY_EVENT_REPLAY_TABS[t]}
					</button>
				))}
			</div>
			{tab === "request" ? (
				<div className="flex flex-col gap-3 pt-1">
					<ul className="flex flex-col gap-1">
						{notes.map((note) => (
							<li key={note} className="text-xs text-stone-500 dark:text-stone-400">
								{note}
							</li>
						))}
					</ul>
					<EventReplay steps={requestSteps} origin={data.event.occurredAt} testId="replay-request" detailFor={detailFor} />
					<StepRecords steps={data.request.steps} />
				</div>
			) : (
				<div className="flex flex-col gap-3 pt-1">
					{session ? (
						<>
							<p className={MUTED}>{m.SECURITY_EVENT_SESSION_INTRO(session.client, stamp(session.start), stamp(session.end))}</p>
							{session.client ? (
								<Link href={actorInvestigationHref(session.by === "network" ? "network" : "ip", session.client)} className={cn("text-sm", LINK)} data-testid="session-actor-link">
									{m.SECURITY_EVENT_SESSION_ACTOR(session.client)}
								</Link>
							) : null}
							<ul className="flex flex-col gap-1 text-xs text-stone-500 dark:text-stone-400">
								{session.kind ? <li>{m.SECURITY_EVENT_SESSION_CLIENT_KIND(session.kind)}</li> : null}
								{session.by === "network" ? <li>{m.SECURITY_EVENT_SESSION_BY_NETWORK}</li> : null}
								<li>{m.SECURITY_EVENT_SESSION_PATH_NOTE}</li>
								{session.truncated ? <li>{m.SECURITY_EVENT_SESSION_TRUNCATED(session.requests.length)}</li> : null}
							</ul>
							{session.requests.length ? (
								<>
									<EventReplay steps={sessionSteps} origin={data.event.occurredAt} testId="replay-session" />
									<SessionRecords requests={session.requests} />
								</>
							) : (
								<p className={MUTED}>{m.SECURITY_EVENT_SESSION_EMPTY}</p>
							)}
						</>
					) : (
						<p className={MUTED}>{data.session && "reason" in data.session && data.session.reason === "hidden" ? m.SECURITY_EVENT_SESSION_HIDDEN : m.SECURITY_EVENT_SESSION_NO_CLIENT}</p>
					)}
				</div>
			)}
		</section>
	);
}

const TH_CELL = "px-2 py-1 text-left text-xs font-medium text-stone-500 dark:text-stone-400";
const TD_CELL = "px-2 py-1 align-top text-xs text-stone-800 dark:text-stone-200";

/** SHIELD: security drill-down — the request's steps as a table, each span opening its trace and each Edge step its request's logs. */
function StepRecords({ steps }: { steps: ReplayStep[] }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	if (!steps.length) return null;
	return (
		<div className="overflow-x-auto" data-testid="replay-step-records">
			<table className="w-full min-w-[560px]">
				<caption className="pb-1 text-left text-xs font-medium text-stone-500 dark:text-stone-400">{m.SECURITY_EVENT_STEPS_TABLE}</caption>
				<thead>
					<tr>
						<th className={TH_CELL}>{m.OBSERVABILITY_TIME}</th>
						<th className={TH_CELL}>{m.SECURITY_EVENT_COL_STEP}</th>
						<th className={TH_CELL}>{m.SECURITY_EVENT_COL_RESULT}</th>
						<th className={TH_CELL}>{m.SECURITY_EVENT_COL_RECORD}</th>
					</tr>
				</thead>
				<tbody>
					{steps.map((st) => {
						const span = st.traceId && st.spanId ? inWorkspace(runtimeTraceHref({ traceId: st.traceId, spanId: st.spanId }) ?? "") : null;
						const logs = !span && st.traceId ? inWorkspace(traceLogsHref({ traceId: st.traceId, spanId: st.spanId, around: st.at })) : null;
						return (
							<tr key={st.id} className={cn("border-t border-stone-100 dark:border-stone-800", st.current && "bg-stone-50 dark:bg-stone-900")}>
								<td className={cn(TD_CELL, "whitespace-nowrap tabular-nums")}>{stamp(st.at)}</td>
								<td className={cn(TD_CELL, "break-all")}>{[st.service, st.name, [st.method, st.path || st.route].filter(Boolean).join(" ")].filter(Boolean).join(" · ")}</td>
								<td className={TD_CELL}>{[st.status ? String(st.status) : "", st.decision ?? "", st.rule ?? "", st.durationMs !== undefined ? `${st.durationMs} ms` : ""].filter(Boolean).join(" · ") || "—"}</td>
								<td className={TD_CELL}>
									{span ? (
										<Link href={span} className={LINK}>
											{m.SECURITY_EVENT_OPEN_SPAN}
										</Link>
									) : logs ? (
										<Link href={logs} className={LINK}>
											{m.SECURITY_EVENT_OPEN_LOGS}
										</Link>
									) : (
										"—"
									)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

/** SHIELD: security drill-down — the client's other requests as a table, each opening its trace's logs. */
function SessionRecords({ requests }: { requests: SessionRequest[] }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	return (
		<div className="overflow-x-auto" data-testid="replay-session-records">
			<table className="w-full min-w-[560px]">
				<caption className="pb-1 text-left text-xs font-medium text-stone-500 dark:text-stone-400">{m.SECURITY_EVENT_SESSION_TABLE}</caption>
				<thead>
					<tr>
						<th className={TH_CELL}>{m.OBSERVABILITY_TIME}</th>
						<th className={TH_CELL}>{m.SECURITY_EVENT_COL_STEP}</th>
						<th className={TH_CELL}>{m.SECURITY_EVENT_COL_RESULT}</th>
						<th className={TH_CELL}>{m.SECURITY_EVENT_COL_RECORD}</th>
					</tr>
				</thead>
				<tbody>
					{requests.map((r, i) => {
						const logs = r.traceId ? inWorkspace(traceLogsHref({ traceId: r.traceId, around: r.at })) : null;
						return (
							<tr key={`${r.traceId}-${i}`} className={cn("border-t border-stone-100 dark:border-stone-800", r.current && "bg-stone-50 dark:bg-stone-900")}>
								<td className={cn(TD_CELL, "whitespace-nowrap tabular-nums")}>{stamp(r.at)}</td>
								<td className={cn(TD_CELL, "break-all")}>{[r.method, r.path || r.route].filter(Boolean).join(" ")}</td>
								<td className={TD_CELL}>{[r.status ? String(r.status) : "", r.answered ? m.SECURITY_EVENT_SESSION_STATUS.answered : "", ...r.rules].filter(Boolean).join(" · ") || "—"}</td>
								<td className={TD_CELL}>
									{logs ? (
										<Link href={logs} className={LINK}>
											{m.SECURITY_EVENT_OPEN_LOGS}
										</Link>
									) : (
										"—"
									)}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

/** SHIELD: security event page — the log lines the app wrote for this request (same trace). */
function RequestLogs({ data }: { data: SecurityEventReplay }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const logs = data.logs;
	if (!logs) return null;
	const traceId = data.request.traceId || data.event.traceId;
	const explore = traceId ? inWorkspace(traceLogsHref({ traceId, around: data.event.occurredAt })) : null;
	return (
		<section className={SECTION} aria-labelledby="request-logs-title" data-testid="security-event-logs">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 id="request-logs-title" className={HEADING}>
					{m.SECURITY_EVENT_LOGS_TITLE}
				</h2>
				{explore && logs.state === "ok" ? (
					<Link href={explore} className={cn("text-xs", LINK)}>
						{m.SECURITY_EVENT_LOGS_OPEN}
					</Link>
				) : null}
			</div>
			<p className={MUTED}>{m.SECURITY_EVENT_LOGS_PURPOSE}</p>
			{logs.state === "hidden" ? (
				<p className={MUTED}>{m.SECURITY_EVENT_LOGS_HIDDEN}</p>
			) : logs.state === "none" ? (
				<p className={MUTED}>{m.SECURITY_EVENT_LOGS_NONE}</p>
			) : (
				<div className="max-h-96 overflow-auto">
					<table className="w-full min-w-[560px]">
						<thead>
							<tr>
								<th className={TH_CELL}>{m.OBSERVABILITY_TIME}</th>
								<th className={TH_CELL}>{m.SECURITY_EVENT_FIELD.app}</th>
								<th className={TH_CELL}>{m.OBSERVABILITY_SEVERITY}</th>
								<th className={TH_CELL}>{m.OBSERVABILITY_BODY}</th>
							</tr>
						</thead>
						<tbody>
							{logs.lines.map((l, i) => (
								<tr key={`${l.at}-${i}`} className="border-t border-stone-100 dark:border-stone-800">
									<td className={cn(TD_CELL, "whitespace-nowrap tabular-nums")}>{stamp(l.at)}</td>
									<td className={cn(TD_CELL, "whitespace-nowrap")}>{l.service}</td>
									<td className={cn(TD_CELL, "whitespace-nowrap")}>{l.severity || "—"}</td>
									<td className={cn(TD_CELL, "break-all font-mono")}>{l.body}</td>
								</tr>
							))}
						</tbody>
					</table>
					{logs.truncated ? <p className="pt-1 text-xs text-stone-500 dark:text-stone-400">{m.SECURITY_EVENT_LOGS_TRUNCATED(logs.lines.length)}</p> : null}
				</div>
			)}
		</section>
	);
}

/** The client to follow: a full address when the viewer may see it, else the network. */
export function eventClient(data: SecurityEventReplay): { kind: "ip" | "network"; value: string } | null {
	const waf = data.event.waf?.row;
	if (waf) {
		if (waf.clientIp) return { kind: "ip", value: waf.clientIp };
		if (waf.clientNetwork) return { kind: "network", value: waf.clientNetwork };
	}
	if (data.session && "client" in data.session && data.session.client) return { kind: data.session.by === "address" ? "ip" : "network", value: data.session.client };
	return null;
}

/** SHIELD: security event page — the client's activity around the event: the investigation, embedded. */
function ClientActivity({ data }: { data: SecurityEventReplay }) {
	const m = getMessage();
	const client = eventClient(data);
	const at = Date.parse(data.event.occurredAt);
	const window = Number.isFinite(at) ? { from: new Date(at - SESSION_AROUND_MS).toISOString(), to: new Date(Math.min(Date.now(), at + SESSION_AROUND_MS)).toISOString() } : undefined;
	const query = useMemo(() => {
		if (!client) return null;
		const q = new URLSearchParams({ [client.kind]: client.value });
		if (window) {
			q.set("from", window.from);
			q.set("to", window.to);
		}
		return q.toString();
	}, [client?.kind, client?.value, window?.from, window?.to]); // eslint-disable-line react-hooks/exhaustive-deps
	return (
		<section className={SECTION} aria-labelledby="client-activity-title" data-testid="security-event-client">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2 id="client-activity-title" className={HEADING}>
					{m.SECURITY_EVENT_CLIENT_TITLE}
				</h2>
				{client ? (
					<Link href={investigationHref(client, window)} className={cn("text-xs", LINK)}>
						{m.SECURITY_EVENT_CLIENT_OPEN}
					</Link>
				) : null}
			</div>
			{client ? (
				<>
					<p className={MUTED}>{m.SECURITY_EVENT_CLIENT_PURPOSE(client.value)}</p>
					<InvestigationBody query={query} />
				</>
			) : (
				<p className={MUTED}>{m.SECURITY_EVENT_CLIENT_NONE}</p>
			)}
		</section>
	);
}

/** SHIELD: security event page — an Edge event's details: the Edge panel, on the page. */
function EdgeEventDetails({ data }: { data: SecurityEventReplay }) {
	const m = getMessage();
	const router = useRouter();
	const catalog = useRuleCatalog();
	const waf = data.event.waf!;
	// A filter picked here opens the Edge events list narrowed to it.
	const onFilter = (f: EdgeFilter) => router.push(`/security/events?${new URLSearchParams({ source: "waf", [f.key]: f.value }).toString()}`);
	const others = waf.matches.filter((r) => r !== waf.row && !(r.spanId === waf.row.spanId && r.rule === waf.row.rule && r.time === waf.row.time));
	return (
		<section className={SECTION} data-testid="security-event-edge">
			{others.length ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.SECURITY_EVENT_EDGE_MATCHES(waf.matches.length)}</p> : null}
			<EdgePanel row={waf.row} catalog={catalog} onFilter={onFilter} inPage />
			{others.length ? (
				<details className="border-t border-stone-200 pt-3 dark:border-stone-800">
					<summary className="cursor-pointer text-sm font-medium text-stone-900 dark:text-stone-100">{m.SECURITY_EVENT_EDGE_OTHER}</summary>
					<div className="mt-3 flex flex-col gap-6">
						{others.map((r, i) => (
							<EdgePanel key={`${r.spanId}-${r.rule}-${i}`} row={r} catalog={catalog} onFilter={onFilter} inPage />
						))}
					</div>
				</details>
			) : null}
		</section>
	);
}

// SHIELD: investigation detail pages — the event page draws this on its Details tab, from the replay the investigation read.
export function EventBody({ data }: { data: SecurityEventReplay }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const project = useRootStore(getCurrentProject);
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { event } = data;
	const F = m.SECURITY_EVENT_FIELD;
	const rasp = event.rasp;
	const ai = event.ai;
	const enforced = isEnforced(event);
	const decision = rasp ? m.RASP_DECISION_LABELS[rasp.decision] || rasp.decision : m.AI_SECURITY_ACTION_LABELS[ai?.action ?? ""] || ai?.action || "";
	const mode = rasp ? m.RASP_MODE_LABELS[rasp.mode] || rasp.mode : m.AI_SECURITY_MODE_LABELS[ai?.mode ?? ""] || ai?.mode || "";
	const meaning = rasp ? m.SECURITY_EVENT_ATTACK_MEANING[rasp.attack] : m.AI_SECURITY_CHECK_HINTS[AI_CHECK_MESSAGE_KEYS[ai?.check ?? ""] || ""];
	const modeMeaning = rasp ? m.SECURITY_EVENT_MODE_MEANING[rasp.mode] : "";
	const traceStep = data.request.steps.find((s) => s.traceId && s.spanId);
	const traceHref = traceStep ? inWorkspace(runtimeTraceHref({ traceId: traceStep.traceId!, spanId: traceStep.spanId! }) ?? "") : null;
	const client = data.session && "client" in data.session ? data.session.client : "";

	return (
		<div className="flex flex-col gap-4">
			<section className="flex flex-col gap-2" aria-labelledby="event-what">
				<div className="flex flex-wrap items-center gap-2">
					<span className={cn(BADGE, TONE.neutral)}>{m.SECURITY_EVENT_SOURCE_LABELS[event.source]}</span>
					{decision ? <span className={cn(BADGE, enforced ? TONE.ok : TONE.stop)}>{decision}</span> : null}
					{mode ? <span className={cn(BADGE, TONE.neutral)}>{mode}</span> : null}
				</div>
				<h2 id="event-what" className="text-base font-semibold text-stone-900 dark:text-stone-100">
					{eventSummary(event, m)}
				</h2>
				{(rasp?.count ?? ai?.count ?? 1) > 1 ? <p className={MUTED}>{m.SECURITY_EVENT_REPEATS(rasp?.count ?? ai?.count ?? 1)}</p> : null}
			</section>

			{event.waf ? <EdgeEventDetails data={data} /> : null}
			<div className={cn("grid grid-cols-1 gap-4 lg:grid-cols-2", event.waf && "hidden")}>
				<section className={SECTION}>
					<h3 className={HEADING}>{m.SECURITY_EVENT_SECTION_WHAT}</h3>
					<dl>
						{rasp ? (
							<>
								<Fact label={F.attack}>{attackLabel(event, m)}</Fact>
								<Fact label={F.rule}>
									<Value value={rasp.rule} mono />
								</Fact>
							</>
						) : (
							<>
								<Fact label={F.check}>{checkLabel(ai?.check ?? "", m)}</Fact>
								<Fact label={F.kind}>{attackLabel(event, m)}</Fact>
								<Fact label={F.rules}>
									<Value value={ai?.rules ?? ""} mono />
								</Fact>
							</>
						)}
						<Fact label={rasp ? F.decision : F.action}>
							<Value value={decision} />
						</Fact>
						<Fact label={F.mode}>
							<Value value={mode} />
						</Fact>
					</dl>
				</section>

				<section className={SECTION}>
					<h3 className={HEADING}>{m.SECURITY_EVENT_SECTION_WHY}</h3>
					{meaning ? <p className="text-sm text-stone-700 dark:text-stone-300">{meaning}</p> : null}
					{modeMeaning ? <p className="text-sm text-stone-700 dark:text-stone-300">{modeMeaning}</p> : null}
					{rasp?.cve ? (
						<dl>
							<Fact label={F.cve}>
								<Value value={rasp.cve} mono />
							</Fact>
						</dl>
					) : null}
				</section>

				<section className={SECTION}>
					<h3 className={HEADING}>{m.SECURITY_EVENT_SECTION_WHERE}</h3>
					<dl>
						{rasp ? (
							<>
								<Fact label={F.sink}>
									<Value value={rasp.sink} mono />
								</Fact>
								<Fact label={F.input}>
									<Value value={rasp.inputKey} mono />
								</Fact>
								<Fact label={F.inputSource}>
									<Value value={m.RASP_SOURCE_LABELS[rasp.source] || rasp.source} />
								</Fact>
								<Fact label={F.route}>
									<Value value={rasp.route} mono />
								</Fact>
								<Fact label={F.method}>
									<Value value={rasp.method} mono />
								</Fact>
								<Fact label={F.framework}>
									<Value value={rasp.framework} />
								</Fact>
								<Fact label={F.language}>
									<Value value={rasp.language} />
								</Fact>
								<Fact label={F.configVersion}>
									<Value value={rasp.configVersion} mono />
								</Fact>
								{rasp.target ? (
									<Fact label={F.target}>
										<Value value={rasp.target} mono />
									</Fact>
								) : null}
								{/* SHIELD: behavior profiles — the shape and profile version of a novel behavior. */}
								{rasp.shape ? (
									<Fact label={m.SECURITY_EVENT_FIELD_SHAPE}>
										<Value value={rasp.shape} mono />
									</Fact>
								) : null}
								{rasp.profileVersion ? (
									<Fact label={m.SECURITY_EVENT_FIELD_PROFILE_VERSION}>
										<Value value={rasp.profileVersion} mono />
									</Fact>
								) : null}
								<Fact label={F.snippet}>
									{rasp.snippet ? <code className="block overflow-x-auto whitespace-pre rounded-sm bg-stone-100 px-2 py-1 text-xs dark:bg-stone-900">{rasp.snippet}</code> : <span className={MUTED}>{m.SECURITY_EVENT_SNIPPET_NOT_CAPTURED}</span>}
								</Fact>
							</>
						) : (
							<>
								<Fact label={F.tool}>
									<Value value={ai?.tool ?? ""} mono />
								</Fact>
								<Fact label={F.server}>
									<Value value={ai?.server ?? ""} mono />
								</Fact>
								<Fact label={F.detail}>
									<Value value={ai?.detail ?? ""} />
								</Fact>
							</>
						)}
					</dl>
					{Object.keys(data.captures ?? {}).length ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.CAPTURED_CONTENTS_IN_REPLAY}</p>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{m.SECURITY_EVENT_CONTENT_NOT_CAPTURED}{" "}
							<Link className={LINK} href="/settings/data-retention">
								{m.SECURITY_EVENT_DATA_RETENTION}
							</Link>
						</p>
					)}
				</section>

				<section className={SECTION}>
					<h3 className={HEADING}>{m.SECURITY_EVENT_SECTION_CONTEXT}</h3>
					<dl>
						<Fact label={F.app}>
							<Value value={event.app} />
						</Fact>
						<Fact label={F.project}>
							<Value value={project?.name ?? ""} />
						</Fact>
						<Fact label={F.environment}>
							<Value value={environment ?? ""} />
						</Fact>
						<Fact label={F.time}>{stamp(event.occurredAt)}</Fact>
						<Fact label={F.eventId}>
							<Value value={event.eventId} mono />
						</Fact>
					</dl>
				</section>
			</div>

			<section className={SECTION}>
				<h3 className={HEADING}>{m.SECURITY_EVENT_SECTION_ACTIONS}</h3>
				<div className="flex flex-wrap items-start gap-2">
					{event.app ? (
						<Button size="sm" asChild>
							<Link href={appSecurityHref(event.app)}>{m.SECURITY_EVENT_OPEN_APP}</Link>
						</Button>
					) : null}
					{event.app && rasp ? (
						<Button size="sm" variant="outline" asChild>
							<Link href={wafRaspAppLink(event.app)}>{m.SECURITY_EVENT_CHANGE_MODE}</Link>
						</Button>
					) : null}
					{traceHref ? (
						<Button size="sm" variant="outline" asChild>
							<Link href={traceHref}>{m.SECURITY_EVENT_OPEN_TRACE}</Link>
						</Button>
					) : null}
					<OpenCaseButton data={data} />
					{event.source === "waf" ? (
						<AskRexButton item={{ kind: "trace", id: event.traceId || event.eventId }} />
					) : (
						<AskRexButton item={{ kind: "event", id: event.eventId, source: event.source, ...(event.app ? { service: event.app } : {}), ...(event.occurredAt ? { at: event.occurredAt } : {}) }} />
					)}
					{client && !event.waf ? <EdgeBlockButton address={client} compact /> : null}
				</div>
				{client || event.waf ? null : <p className="text-xs text-stone-500 dark:text-stone-400">{m.SECURITY_EVENT_BLOCK_UNKNOWN}</p>}
				{/* SHIELD: behavior profiles — approve a novel behavior as normal, or deny it. */}
				{rasp?.attack === "novel_behavior" && rasp.shape ? <BehaviorEventActions app={event.app} rule={rasp.rule} route={rasp.route} shape={rasp.shape} /> : null}
			</section>

			<Replay data={data} />
			<RequestLogs data={data} />
			<ClientActivity data={data} />
		</div>
	);
}

export default function SecurityEvent({ id, search }: { id: string; search: string }) {
	const m = getMessage();
	const { load, retry } = useSecurityEvent(id, search, useScopeKey());

	return (
		<div className="flex flex-col gap-4 p-4">
			<Link href="/detections" className={cn("text-sm", LINK)}>
				{m.SECURITY_EVENT_BACK}
			</Link>
			{load.state === "loading" ? (
				<p role="status" className={MUTED}>
					{m.SECURITY_EVENT_LOADING}
				</p>
			) : load.state === "ok" && load.data ? (
				<EventBody data={load.data} />
			) : load.state === "error" ? (
				<div className="flex flex-col items-start gap-2" role="alert">
					<p className={MUTED}>{load.error || m.SECURITY_EVENT_LOAD_FAILED}</p>
					<Button size="sm" variant="outline" onClick={() => void retry()}>
						{m.SECURITY_EVENT_RETRY}
					</Button>
				</div>
			) : (
				<p className={MUTED} role="alert">
					{load.error || (load.state === "missing" ? m.SECURITY_EVENT_NOT_FOUND : load.state === "invalid" ? m.SECURITY_EVENT_INVALID : m.SECURITY_EVENT_LOAD_FAILED)}
				</p>
			)}
		</div>
	);
}
