"use client";

/**
 * SHIELD: live map replay — the controls under the live connection map when
 * it replays a past window: the window (last 15 minutes, hour, 6 hours, 24
 * hours, or a custom from–to of at most 7 days) and the frame size, play and
 * pause, speed, step back and forward, and a scrub bar with the activity per
 * frame and markers for attacks that got through, blocks, honeypot hits and
 * the window's events (RASP findings, denied agent calls, containment actions,
 * rule changes). Clicking a marker or an event jumps to its moment and pauses
 * there. One read (/api/security/live/replay) per window; nothing re-reads
 * while it plays.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, Radio, Link2 } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import {
	frameAtFraction,
	frameRange,
	nextFrame,
	REPLAY_BUCKETS_MS,
	REPLAY_FRAME_MS,
	REPLAY_MAX_AGE_MS,
	REPLAY_MAX_WINDOW_MS,
	REPLAY_MIN_WINDOW_MS,
	REPLAY_PRESET_KEYS,
	REPLAY_SPEEDS,
	type ReplayEvent,
	type ReplayPreset,
	type ReplaySpeed,
	type ReplayView,
	type ReplayWindow,
} from "@/lib/security/live/replay";
import type { LiveNode } from "@/lib/security/live/shared";
import { getRequestHeaders } from "@/utils/api";
import { cx } from "@/utils/cx";
import { formatDateTime } from "@/utils/date";
import { THREAT_FILL } from "./threat-style";

const TIME: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "medium" };
export const fmtMoment = (ms: number) => formatDateTime(new Date(ms).toISOString(), TIME);

// ------------------------------------------------------------------ data

export type ReplayState = { status: "idle" | "loading" | "ready" | "error" | "denied"; data: ReplayView | null; error: string | null };

/** The replay read for one url; kept until the url changes. */
export function useReplayData(url: string | null): ReplayState & { retry: () => void } {
	const m = getMessage();
	const [state, setState] = useState<ReplayState>({ status: "idle", data: null, error: null });
	const [nonce, setNonce] = useState(0);
	useEffect(() => {
		if (!url) {
			setState({ status: "idle", data: null, error: null });
			return;
		}
		let live = true;
		setState((s) => ({ status: "loading", data: s.data, error: null }));
		fetch(url, { headers: getRequestHeaders(), cache: "no-store" })
			.then(async (r) => {
				const body = (await r.json().catch(() => ({}))) as { data?: ReplayView; err?: string };
				if (!live) return;
				if (r.status === 401 || r.status === 403) setState({ status: "denied", data: null, error: body.err ?? m.SLV_REPLAY_DENIED });
				else if (!r.ok || !body.data || !Array.isArray(body.data.frames) || !Array.isArray(body.data.nodes)) setState({ status: "error", data: null, error: body.err ?? m.SLV_REPLAY_FAILED });
				else setState({ status: "ready", data: body.data, error: null });
			})
			.catch(() => live && setState({ status: "error", data: null, error: m.SLV_REPLAY_FAILED }));
		return () => {
			live = false;
		};
	}, [url, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
	return { ...state, retry: () => setNonce((n) => n + 1) };
}

/** Plays frames forward at one frame a second times the speed; stops at the last frame. */
export function usePlayback(view: ReplayView | null, frame: number, setFrame: (i: number) => void, playing: boolean, setPlaying: (p: boolean) => void, speed: ReplaySpeed) {
	const at = useRef(frame);
	at.current = frame;
	useEffect(() => {
		if (!playing || !view) return;
		const timer = setInterval(() => {
			const next = nextFrame(view, at.current);
			if (next === null) {
				setPlaying(false);
				return;
			}
			setFrame(next);
		}, REPLAY_FRAME_MS / speed);
		return () => clearInterval(timer);
	}, [playing, view, speed, setFrame, setPlaying]);
}

// ------------------------------------------------------------------ window picker

const toLocalInput = (ms: number) => {
	const d = new Date(ms);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** A custom from–to (local datetime inputs) as a window, or null when it is not one a replay may read. Pure. */
export function customWindow(from: string, to: string, now: number): ReplayWindow | null {
	const a = Date.parse(from);
	const b = Date.parse(to);
	if (Number.isNaN(a) || Number.isNaN(b)) return null;
	if (b - a < REPLAY_MIN_WINDOW_MS || b - a > REPLAY_MAX_WINDOW_MS || a < now - REPLAY_MAX_AGE_MS || b > now + 60_000) return null;
	return { from: a, to: b };
}

export function ReplayPicker({
	active,
	window,
	bucketMs,
	onPreset,
	onCustom,
	onBucket,
}: {
	active: boolean;
	window: ReplayWindow | null;
	bucketMs: number | null;
	onPreset: (p: ReplayPreset) => void;
	onCustom: (w: ReplayWindow) => void;
	onBucket: (ms: number | null) => void;
}) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const [from, setFrom] = useState("");
	const [to, setTo] = useState("");
	const [invalid, setInvalid] = useState(false);
	useEffect(() => {
		if (!open) return;
		const now = Date.now();
		setFrom(toLocalInput(window?.from ?? now - 3_600_000));
		setTo(toLocalInput(window?.to ?? now));
		setInvalid(false);
	}, [open]); // eslint-disable-line react-hooks/exhaustive-deps
	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-1" role="group" aria-label={m.SLV_REPLAY_WINDOW_LABEL}>
				{REPLAY_PRESET_KEYS.map((p) => (
					<Button key={p} size="xs" color="secondary" onPress={() => onPreset(p)}>
						{m.SLV_REPLAY_PRESETS[p] ?? p}
					</Button>
				))}
				<Button size="xs" color={open ? "primary" : "secondary"} aria-expanded={open} onPress={() => setOpen((o) => !o)}>
					{m.SLV_REPLAY_CUSTOM}
				</Button>
				{active ? (
					<label className="ml-1 flex items-center gap-1 text-xs text-tertiary">
						<span>{m.SLV_REPLAY_BUCKET}</span>
						<select
							value={bucketMs ?? ""}
							onChange={(e) => onBucket(e.target.value ? Number(e.target.value) : null)}
							className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary focus-visible:outline-2 focus-visible:outline-brand"
						>
							<option value="">{m.SLV_REPLAY_BUCKET_AUTO}</option>
							{REPLAY_BUCKETS_MS.map((b) => (
								<option key={b} value={b}>
									{m.SLV_REPLAY_BUCKET_LABEL(b)}
								</option>
							))}
						</select>
					</label>
				) : null}
			</div>
			{open ? (
				<form
					className="flex flex-wrap items-end gap-2 text-xs"
					onSubmit={(e) => {
						e.preventDefault();
						const w = customWindow(from, to, Date.now());
						setInvalid(!w);
						if (w) {
							setOpen(false);
							onCustom(w);
						}
					}}
				>
					<label className="flex flex-col gap-0.5 text-tertiary">
						<span>{m.SLV_REPLAY_FROM}</span>
						<input type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-text-primary" />
					</label>
					<label className="flex flex-col gap-0.5 text-tertiary">
						<span>{m.SLV_REPLAY_TO}</span>
						<input type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-text-primary" />
					</label>
					<Button size="xs" color="primary" type="submit">
						{m.SLV_REPLAY_APPLY}
					</Button>
					{invalid ? (
						<p role="alert" className="w-full text-error-primary">
							{m.SLV_REPLAY_CUSTOM_INVALID}
						</p>
					) : null}
				</form>
			) : null}
		</div>
	);
}

// ------------------------------------------------------------------ timeline

const MARK_ROWS = { attack: 0, block: 1, trap: 2 } as const;
const EVENT_TONE: Record<string, string> = { containment: THREAT_FILL.blocked, response: THREAT_FILL.blocked, rule_change: "fill-fg-brand-primary", rasp: THREAT_FILL.attack, denied: THREAT_FILL.blocked };

export function ReplayTimeline({
	view,
	frame,
	playing,
	speed,
	onFrame,
	onPlaying,
	onSpeed,
	onBackToLive,
	onCopyLink,
	copied,
}: {
	view: ReplayView;
	frame: number;
	playing: boolean;
	speed: ReplaySpeed;
	/** Jump to a frame; `pause` stops playback there (a marker or a scrub). */
	onFrame: (i: number, pause?: boolean) => void;
	onPlaying: (p: boolean) => void;
	onSpeed: (s: ReplaySpeed) => void;
	onBackToLive: () => void;
	onCopyLink: () => void;
	copied: boolean;
}) {
	const m = getMessage();
	const n = view.frames.length || 1;
	const W = 1000;
	const H = 64;
	const top = 18;
	const bw = W / n;
	const max = Math.max(1, ...view.frames.map((f) => f.activity));
	const range = frameRange(view, frame);
	const area = useMemo(() => {
		const pts = view.frames.map((f, i) => `${(i + 0.5) * bw},${H - 2 - (f.activity / max) * (H - top - 4)}`);
		return pts.length ? `M0,${H - 2} L${pts.join(" L")} L${W},${H - 2} Z` : "";
	}, [view.frames, bw, max]);
	const discrete = view.events.filter((e) => e.kind === "containment" || e.kind === "response" || e.kind === "rule_change" || e.kind === "rasp" || e.kind === "denied");
	const svg = useRef<SVGSVGElement>(null);
	const scrubTo = useCallback(
		(clientX: number) => {
			const box = svg.current?.getBoundingClientRect();
			if (!box || box.width <= 0) return;
			onFrame(frameAtFraction(view, (clientX - box.left) / box.width), true);
		},
		[onFrame, view]
	);

	return (
		<div className="flex flex-col gap-2">
			<div className="flex flex-wrap items-center gap-1">
				<Button size="xs" color="secondary" iconLeading={ChevronLeft} aria-label={m.SLV_REPLAY_STEP_BACK} isDisabled={frame <= 0} onPress={() => onFrame(frame - 1, true)} />
				<Button size="xs" color="primary" iconLeading={playing ? Pause : Play} onPress={() => onPlaying(!playing)}>
					{playing ? m.SLV_REPLAY_PAUSE : m.SLV_REPLAY_PLAY}
				</Button>
				<Button size="xs" color="secondary" iconLeading={ChevronRight} aria-label={m.SLV_REPLAY_STEP_FORWARD} isDisabled={frame >= n - 1} onPress={() => onFrame(frame + 1, true)} />
				<div className="ml-1 flex items-center gap-1" role="group" aria-label={m.SLV_REPLAY_SPEED}>
					{REPLAY_SPEEDS.map((s) => (
						<Button key={s} size="xs" color={s === speed ? "primary" : "secondary"} aria-pressed={s === speed} onPress={() => onSpeed(s)}>
							{m.SLV_REPLAY_SPEED_LABEL(s)}
						</Button>
					))}
				</div>
				<span className="ml-1 text-xs tabular-nums text-secondary" aria-live="polite">
					{m.SLV_REPLAY_FRAME(frame + 1, n, fmtMoment(range.from), fmtMoment(range.to))}
				</span>
				<div className="ml-auto flex items-center gap-1">
					<Button size="xs" color="secondary" iconLeading={Link2} onPress={onCopyLink}>
						{m.SLV_REPLAY_COPY_LINK}
					</Button>
					<Button size="xs" color="secondary" iconLeading={Radio} onPress={onBackToLive}>
						{m.SLV_REPLAY_BACK_TO_LIVE}
					</Button>
				</div>
			</div>
			{copied ? (
				<p className="text-xs text-tertiary" role="status">
					{m.SLV_REPLAY_LINK_COPIED}
				</p>
			) : null}
			<svg
				ref={svg}
				viewBox={`0 0 ${W} ${H}`}
				preserveAspectRatio="none"
				className="h-16 w-full cursor-pointer select-none rounded-md bg-bg-secondary"
				role="img"
				aria-label={m.SLV_REPLAY_SCRUB_LABEL}
				onClick={(e) => scrubTo(e.clientX)}
			>
				<path d={area} className="fill-fg-quaternary/30 stroke-fg-quaternary" strokeWidth={1} vectorEffect="non-scaling-stroke" />
				{view.frames.map((f, i) => (
					<g key={i}>
						{(["attack", "block", "trap"] as const).map((k) => {
							const v = k === "attack" ? f.attacks : k === "block" ? f.blocked : f.traps;
							if (!v) return null;
							const fill = k === "attack" ? THREAT_FILL.attack : k === "block" ? THREAT_FILL.blocked : THREAT_FILL.suspicious;
							return <rect key={k} x={i * bw} y={MARK_ROWS[k] * 5} width={Math.max(1.5, bw - 0.5)} height={4} className={fill} />;
						})}
					</g>
				))}
				<rect x={frame * bw} y={0} width={Math.max(2, bw)} height={H} className="fill-fg-brand-primary/20" />
				<line x1={(frame + 0.5) * bw} x2={(frame + 0.5) * bw} y1={0} y2={H} className="stroke-fg-brand-primary" strokeWidth={2} vectorEffect="non-scaling-stroke" />
			</svg>
			<input
				type="range"
				min={0}
				max={n - 1}
				step={1}
				value={frame}
				onChange={(e) => onFrame(Number(e.target.value), true)}
				aria-label={m.SLV_REPLAY_SCRUB_LABEL}
				aria-valuetext={m.SLV_REPLAY_SCRUB_VALUE(frame + 1, n, fmtMoment(range.from))}
				className="w-full accent-brand-solid"
			/>
			{discrete.length ? (
				<ul className="flex flex-wrap gap-1" aria-label={m.SLV_REPLAY_EVENTS_TITLE}>
					{discrete.slice(0, 40).map((e) => (
						<li key={e.id}>
							<button
								type="button"
								onClick={() => onFrame(e.frame, true)}
								aria-label={m.SLV_REPLAY_EVENT_JUMP(m.SLV_REPLAY_EVENT_KINDS[e.kind] ?? e.kind, e.subject, fmtMoment(Date.parse(e.at)))}
								title={`${m.SLV_REPLAY_EVENT_KINDS[e.kind] ?? e.kind}: ${e.subject}`}
								className={cx("flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]", e.frame === frame ? "border-brand bg-brand-primary text-brand-secondary" : "border-secondary text-secondary hover:bg-bg-secondary")}
							>
								<svg width="8" height="8" aria-hidden>
									<rect width="8" height="8" rx={e.kind === "rule_change" ? 1 : 4} className={EVENT_TONE[e.kind] ?? THREAT_FILL.suspicious} />
								</svg>
								{formatDateTime(e.at, { timeStyle: "short" })} · {m.SLV_REPLAY_EVENT_KINDS[e.kind] ?? e.kind}
							</button>
						</li>
					))}
				</ul>
			) : null}
		</div>
	);
}

// ------------------------------------------------------------------ events list (the table view)

export function ReplayEvents({ view, frame, title, onJump }: { view: ReplayView; frame: number; title: (n: LiveNode) => string; onJump: (e: ReplayEvent) => void }) {
	const m = getMessage();
	const nodes = useMemo(() => new Map(view.nodes.map((n) => [n.id, n])), [view.nodes]);
	if (!view.events.length) return <p className="text-xs text-tertiary">{m.SLV_REPLAY_EVENTS_EMPTY}</p>;
	return (
		<table className="w-full text-xs" aria-label={m.SLV_REPLAY_EVENTS_TITLE}>
			<caption className="py-1 text-left text-xs font-medium text-secondary">{m.SLV_REPLAY_EVENTS_TITLE}</caption>
			<thead>
				<tr className="text-left text-tertiary">
					<th className="py-1 font-medium">{m.SLV_REPLAY_COL_TIME}</th>
					<th className="py-1 font-medium">{m.SLV_REPLAY_COL_EVENT}</th>
					<th className="py-1 font-medium">{m.SLV_REPLAY_COL_SUBJECT}</th>
					<th className="py-1 text-right font-medium">{m.SLV_REPLAY_COL_COUNT}</th>
				</tr>
			</thead>
			<tbody>
				{view.events.map((e) => {
					const node = e.nodeId ? nodes.get(e.nodeId) : undefined;
					const subject = node ? title(node) : e.subject;
					return (
						<tr key={e.id} className={cx("border-t border-secondary", e.frame === frame && "bg-bg-secondary")}>
							<td className="py-1 tabular-nums">
								<button type="button" className="text-left hover:underline" onClick={() => onJump(e)} aria-label={m.SLV_REPLAY_EVENT_JUMP(m.SLV_REPLAY_EVENT_KINDS[e.kind] ?? e.kind, subject, fmtMoment(Date.parse(e.at)))}>
									{fmtMoment(Date.parse(e.at))}
								</button>
							</td>
							<td className="py-1">{m.SLV_REPLAY_EVENT_KINDS[e.kind] ?? e.kind}</td>
							<td className="py-1 break-all">{[subject, e.detail].filter(Boolean).join(" · ")}</td>
							<td className="py-1 text-right tabular-nums">{e.count.toLocaleString("en-US")}</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}
