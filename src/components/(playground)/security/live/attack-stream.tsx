"use client";

/**
 * SHIELD: live attack stream — a tail of security events for an analyst's
 * second monitor: flagged Edge requests, RASP findings, denied or waiting
 * agent tool calls and response-rule records, newest on top. New ones slide
 * in (not with reduced motion). Pause holds new events aside and says how
 * many are waiting; Resume shows them. Filters by layer, threat, app and
 * free text. Each actor opens the actor investigation.
 *
 * Bounded and polling-based: one read every 5 s while the tab is visible
 * (/api/security/live/stream?since=…), answered from a per-environment cache;
 * the page keeps at most 500 events.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import { Note, SURFACE } from "@/components/(playground)/command-center/frame/parts";
import getMessage from "@/constants/messages";
import { LIVE_THREATS, SLV_API, SLV_MAX_BACKOFF_MS, SLV_POLL_MS, STREAM_LAYERS, type LivePartState, type LiveThreat, type StreamEvent, type StreamLayer, type StreamView } from "@/lib/security/live/shared";
import { edgeCategoryOf } from "@/lib/security/runtime-events/shared";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { cx } from "@/utils/cx";
import { actorHref } from "./live-panel";
// SHIELD: security drill-down — every row opens its raw record (RASP event, Edge request logs, response action).
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";
import { liveRecordHref } from "@/lib/security/drill/record-links";
import { ThreatBadge } from "./threat-style";

export const STREAM_KEEP = 500;

/** New events merged into what is on screen: no duplicates, newest first, bounded. */
export function mergeEvents(current: StreamEvent[], incoming: StreamEvent[], keep = STREAM_KEEP): StreamEvent[] {
	const seen = new Set(current.map((e) => e.id));
	const fresh = incoming.filter((e) => !seen.has(e.id));
	if (!fresh.length) return current;
	return [...fresh, ...current].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id)).slice(0, keep);
}

/** A label for one thing that happened. */
export function whatLabel(layer: StreamLayer, value: string): string {
	const m = getMessage();
	if (layer === "edge") {
		if (value.startsWith("waf.")) return m.SLV_WAF_RULE_LABELS[value] ?? value;
		const c = edgeCategoryOf(value);
		return m.SCC_CATEGORY_LABELS[c] ?? value;
	}
	if (layer === "rasp") return m.RASP_ATTACK_LABELS[value] ?? value;
	if (layer === "rules" || layer === "agents") return m.SLV_OUTCOME_LABELS[value] ?? value;
	return value;
}

const time = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export default function AttackStream() {
	const m = getMessage();
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const configs = useRootStore(getDatabaseConfigList) as { id: string; isCurrent?: boolean }[] | undefined;
	const configId = Array.isArray(configs) ? (configs.find((c) => c.isCurrent)?.id ?? null) : null;
	const projectId = project?.id ?? null;
	const [events, setEvents] = useState<StreamEvent[]>([]);
	const [pending, setPending] = useState<StreamEvent[]>([]);
	const [parts, setParts] = useState<Record<StreamLayer, LivePartState> | null>(null);
	const [status, setStatus] = useState<"loading" | "ready" | "error" | "denied" | "locked">("loading");
	const [error, setError] = useState<string | null>(null);
	const [paused, setPaused] = useState(false);
	const [fresh, setFresh] = useState<Set<string>>(new Set());
	const [layers, setLayers] = useState<Set<StreamLayer>>(new Set(STREAM_LAYERS));
	const [threats, setThreats] = useState<Set<LiveThreat>>(new Set(["suspicious", "blocked", "attack"]));
	const [app, setApp] = useState("");
	const [text, setText] = useState("");
	const pausedRef = useRef(paused);
	pausedRef.current = paused;

	// One loop per environment: the first read is recorded as data access, the rest ask only for what is newer.
	useEffect(() => {
		setEvents([]);
		setPending([]);
		setStatus("loading");
		if (!projectId) return;
		let done = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let since: string | null = null;
		let failures = 0;
		const visible = () => typeof document === "undefined" || document.visibilityState === "visible";
		const tick = async () => {
			if (done) return;
			if (visible()) {
				try {
					const response = await fetch(`${SLV_API}/stream${since ? `?since=${encodeURIComponent(since)}` : ""}`, { headers: getRequestHeaders(), cache: "no-store" });
					const body = (await response.json().catch(() => ({}))) as { data?: StreamView; err?: string };
					if (done) return;
					if (response.status === 402) {
						setStatus("locked");
						setError(body.err ?? null);
						return;
					}
					if (response.status === 401 || response.status === 403) {
						setStatus("denied");
						setError(body.err ?? null);
						return;
					}
					if (!response.ok || !body.data) throw new Error(body.err || m.SLV_LOAD_FAILED);
					failures = 0;
					const incoming = body.data.events;
					// The next read overlaps the last minute: a source that reports late is still caught, and ids keep rows single.
					const newest = incoming.length ? Date.parse(incoming[0].at) - 60_000 : Date.parse(body.data.generatedAt) - 60_000;
					if (!since || newest > Date.parse(since)) since = new Date(newest).toISOString();
					setParts(body.data.parts);
					setStatus("ready");
					setError(null);
					if (pausedRef.current) setPending((p) => mergeEvents(p, incoming));
					else {
						setEvents((e) => mergeEvents(e, incoming));
						setFresh(new Set(incoming.map((e) => e.id)));
					}
				} catch (err) {
					failures += 1;
					setStatus("error");
					setError(err instanceof Error ? err.message : m.SLV_LOAD_FAILED);
				}
			}
			if (!done) timer = setTimeout(() => void tick(), Math.min(SLV_MAX_BACKOFF_MS, SLV_POLL_MS.stream * 2 ** failures));
		};
		void tick();
		return () => {
			done = true;
			clearTimeout(timer);
		};
	}, [projectId, configId, m]);

	const resume = useCallback(() => {
		setPaused(false);
		setEvents((e) => mergeEvents(e, pending));
		setFresh(new Set(pending.map((e) => e.id)));
		setPending([]);
	}, [pending]);

	const apps = useMemo(() => Array.from(new Set(events.map((e) => e.app).filter(Boolean))).sort(), [events]);
	const shown = useMemo(() => {
		const q = text.trim().toLowerCase();
		return events.filter(
			(e) =>
				layers.has(e.layer) &&
				threats.has(e.threat) &&
				(!app || e.app === app) &&
				(!q || [e.actor, e.app, e.route, ...e.what].some((v) => v.toLowerCase().includes(q)))
		);
	}, [events, layers, threats, app, text]);

	const toggle = <T,>(set: Set<T>, value: T) => {
		const next = new Set(set);
		if (next.has(value)) next.delete(value);
		else next.add(value);
		return next;
	};

	if (!projectId) return <Note>{m.SLV_NO_PROJECT}</Note>;
	if (status === "locked") return <Note>{error ?? m.SLV_LOCKED}</Note>;
	if (status === "denied") return <Note>{error ?? m.SLV_DENIED}</Note>;

	return (
		<section className={cx(SURFACE, "flex flex-col gap-3 p-3 lg:p-4")} aria-label={m.SLV_STREAM_TITLE}>
			<style>{`
				@keyframes seclive-in { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
				.seclive-in { animation: seclive-in 0.35s ease-out; }
				@media (prefers-reduced-motion: reduce) { .seclive-in { animation: none; } }
			`}</style>
			<div className="flex flex-wrap items-center gap-2">
				<div className="flex flex-col">
					<h2 className="text-sm font-semibold text-text-primary">{m.SLV_STREAM_TITLE}</h2>
					<p className="text-xs text-tertiary">{m.CHART_CAPTION({ measure: m.SLV_STREAM_MEASURE, window: m.SLV_PERIOD_5M, scope: app || m.SLV_ALL_APPS })}</p>
				</div>
				<span className="flex items-center gap-1.5 text-xs text-tertiary" aria-live="polite">
					<span className={paused ? "size-2 rounded-full bg-fg-quaternary" : "size-2 animate-pulse rounded-full bg-fg-success-secondary"} aria-hidden />
					{paused ? m.SLV_STREAM_PAUSED(pending.length) : m.SLV_LIVE}
				</span>
				<div className="ml-auto">
					{paused ? (
						<Button size="xs" color="primary" iconLeading={Play} onPress={resume}>
							{pending.length ? m.SLV_STREAM_SHOW_NEW(pending.length) : m.SLV_RESUME}
						</Button>
					) : (
						<Button size="xs" color="secondary" iconLeading={Pause} onPress={() => setPaused(true)}>
							{m.SLV_PAUSE}
						</Button>
					)}
				</div>
			</div>

			<div className="flex flex-wrap items-center gap-2">
				<div className="flex flex-wrap items-center gap-1" role="group" aria-label={m.SLV_STREAM_LAYERS_LABEL}>
					{STREAM_LAYERS.map((l) => (
						<Button key={l} size="xs" color={layers.has(l) ? "primary" : "secondary"} aria-pressed={layers.has(l)} onPress={() => setLayers((s) => toggle(s, l))}>
							{m.SLV_LAYER_LABELS[l]}
						</Button>
					))}
				</div>
				<div className="flex flex-wrap items-center gap-1" role="group" aria-label={m.SLV_STREAM_THREATS_LABEL}>
					{LIVE_THREATS.map((t) => (
						<Button key={t} size="xs" color={threats.has(t) ? "primary" : "secondary"} aria-pressed={threats.has(t)} onPress={() => setThreats((s) => toggle(s, t))}>
							{m.SLV_THREAT_LABELS[t]}
						</Button>
					))}
				</div>
				<label className="flex items-center gap-1 text-xs text-tertiary">
					<span>{m.SLV_APP_LABEL}</span>
					<select value={app} onChange={(e) => setApp(e.target.value)} className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary">
						<option value="">{m.SLV_ALL_APPS}</option>
						{apps.map((a) => (
							<option key={a} value={a}>
								{a}
							</option>
						))}
					</select>
				</label>
				<input
					type="search"
					value={text}
					onChange={(e) => setText(e.target.value)}
					placeholder={m.SLV_STREAM_SEARCH}
					aria-label={m.SLV_STREAM_SEARCH}
					className="min-w-40 flex-1 rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary"
				/>
			</div>

			{status === "error" ? (
				<div role="alert" className="rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
					{events.length ? m.SLV_STALE(error ?? m.SLV_LOAD_FAILED) : (error ?? m.SLV_LOAD_FAILED)}
				</div>
			) : null}
			{parts && Object.values(parts).some((p) => p === "failed") ? <Note tone="warning">{m.CHART_PARTIAL}</Note> : null}
			{parts?.agents === "denied" ? <p className="text-[11px] text-quaternary">{m.SLV_PART_NOTE.agents.denied}</p> : null}

			{status === "loading" && !events.length ? (
				<div className="flex flex-col gap-1" aria-busy>
					{Array.from({ length: 6 }, (_, i) => (
						<div key={i} className="h-8 animate-pulse rounded bg-bg-tertiary" />
					))}
				</div>
			) : shown.length === 0 ? (
				<Note>{events.length ? m.SLV_STREAM_FILTERED_EMPTY : m.SLV_STREAM_EMPTY}</Note>
			) : (
				<ol className="flex max-h-[70vh] flex-col overflow-y-auto" aria-label={m.SLV_STREAM_TITLE}>
					{shown.map((e) => (
						<li key={e.id} className={cx("grid grid-cols-[4.5rem_5rem_7rem_1fr] items-center gap-2 border-t border-secondary py-1.5 text-xs first:border-t-0", fresh.has(e.id) && "seclive-in")}>
							<time dateTime={e.at} className="tabular-nums text-tertiary">
								{time.format(new Date(e.at))}
							</time>
							<span className="text-tertiary">{m.SLV_LAYER_LABELS[e.layer]}</span>
							<ThreatBadge threat={e.threat} />
							<span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
								{e.actorKey ? (
									<Link href={e.actorKey.startsWith("agent:") ? actorHref("agent", e.actorKey.slice(6)) : actorHref("network", e.actorKey)} className="font-mono font-medium text-brand-secondary hover:underline">
										{e.actor || e.actorKey}
									</Link>
								) : e.actor ? (
									<span className="font-mono">{e.actor}</span>
								) : null}
								{e.app || e.route ? <span className="truncate text-secondary">{[e.app, e.route].filter(Boolean).join(" · ")}</span> : null}
								<span className="text-text-primary">{e.what.map((w) => whatLabel(e.layer, w)).join(", ")}</span>
								{e.count > 1 ? <span className="text-tertiary">{m.SLV_TIMES(e.count)}</span> : null}
								<RecordLink row={e} />
							</span>
						</li>
					))}
				</ol>
			)}
		</section>
	);
}

/** SHIELD: security drill-down — the raw record behind a stream or timeline row, or nothing when it has none. */
export function RecordLink({ row }: { row: { id: string; at: string; app?: string; traceId?: string } }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const link = ((l) => (l ? { kind: l.kind, href: inWorkspace(l.href) } : null))(liveRecordHref(row));
	if (!link?.href) return null;
	return (
		<Link href={link.href} className="font-medium text-brand-secondary hover:underline">
			{m.SECDRILL_RECORD_LABELS[link.kind]}
		</Link>
	);
}
