"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

/** One call to play back: when it happened, which edge it travelled, whether it failed. */
export interface ReplayEvent {
	t: number;
	edge: string;
	error: boolean;
}

export interface ReplayState {
	playing: boolean;
	playhead: number;
	/** Wall-clock length of a full playback, in milliseconds. */
	durationMs: number;
	/** Calls and errors per edge up to the playhead. */
	counts: Map<string, { calls: number; errors: number }>;
	/** Edges that carried a call in the last moment of playback. */
	pulses: Set<string>;
	/** Calls up to the playhead, oldest first. */
	played: number;
	play: () => void;
	pause: () => void;
	seek: (t: number) => void;
	restart: () => void;
	setDurationMs: (ms: number) => void;
}

/** How much wall-clock time a pulse stays on an edge after its call plays. */
const PULSE_WALL_MS = 700;

/** Index of the first event after `t` in a list sorted by time. */
export function upperBound(events: ReplayEvent[], t: number): number {
	let lo = 0;
	let hi = events.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (events[mid].t <= t) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/** Calls and errors per edge among the first `count` events. */
export function countEdges(events: ReplayEvent[], count: number) {
	const counts = new Map<string, { calls: number; errors: number }>();
	for (let i = 0; i < count; i++) {
		const e = events[i];
		const c = counts.get(e.edge) ?? { calls: 0, errors: 0 };
		c.calls += 1;
		if (e.error) c.errors += 1;
		counts.set(e.edge, c);
	}
	return counts;
}

/**
 * Plays a list of calls back over a time range: a playhead that moves from
 * `range.start` to `range.end` in `durationMs` of wall-clock time, and at each
 * moment the per-edge counts so far and the edges that just fired. Starts
 * paused at the beginning; stops at the end.
 */
export function useReplay(events: ReplayEvent[], range: { start: number; end: number }, initialDurationMs = 30_000): ReplayState {
	const sorted = useMemo(() => [...events].sort((a, b) => a.t - b.t), [events]);
	const [playing, setPlaying] = useState(false);
	const [playhead, setPlayheadState] = useState(range.start);
	// The loop reads and writes the playhead through a ref, so it never waits on a render.
	const head = useRef(range.start);
	const setPlayhead = useCallback((t: number) => {
		head.current = t;
		setPlayheadState(t);
	}, []);
	const [durationMs, setDurationMs] = useState(initialDurationMs);
	const frame = useRef<number | null>(null);
	const last = useRef<number | null>(null);
	const span = Math.max(1, range.end - range.start);

	useEffect(() => {
		setPlayhead(range.start);
		setPlaying(false);
	}, [range.start, range.end, sorted, setPlayhead]);

	useEffect(() => {
		if (!playing) return;
		const step = (now: number) => {
			const dt = last.current === null ? 0 : now - last.current;
			last.current = now;
			const next = Math.min(range.end, head.current + (dt / durationMs) * span);
			setPlayhead(next);
			if (next >= range.end) {
				setPlaying(false);
				return;
			}
			frame.current = requestAnimationFrame(step);
		};
		frame.current = requestAnimationFrame(step);
		return () => {
			if (frame.current !== null) cancelAnimationFrame(frame.current);
			frame.current = null;
			last.current = null;
		};
	}, [playing, durationMs, span, range.end, setPlayhead]);

	const played = useMemo(() => upperBound(sorted, playhead), [sorted, playhead]);
	const counts = useMemo(() => countEdges(sorted, played), [sorted, played]);
	const pulses = useMemo(() => {
		const since = playhead - (PULSE_WALL_MS / durationMs) * span;
		const set = new Set<string>();
		for (let i = played - 1; i >= 0 && sorted[i].t > since; i--) set.add(sorted[i].edge);
		return set;
	}, [sorted, played, playhead, durationMs, span]);

	const play = useCallback(() => {
		if (head.current >= range.end) setPlayhead(range.start);
		setPlaying(true);
	}, [range.start, range.end, setPlayhead]);
	const pause = useCallback(() => setPlaying(false), []);
	const seek = useCallback(
		(t: number) => setPlayhead(Math.min(range.end, Math.max(range.start, t))),
		[range.start, range.end, setPlayhead]
	);
	const restart = useCallback(() => {
		setPlayhead(range.start);
		setPlaying(true);
	}, [range.start, setPlayhead]);

	return { playing, playhead, durationMs, counts, pulses, played, play, pause, seek, restart, setDurationMs };
}
