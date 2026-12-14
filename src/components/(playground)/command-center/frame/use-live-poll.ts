"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MODULE_REQUIRED_CODE } from "@/lib/modules/catalog";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: command-center frame — one aggregate read, asked again every
// `intervalMs` (never faster than 15 s) while the tab is visible and the
// person has not paused it. The last good answer stays on screen while the
// next one loads or fails; failures back off. A 402 (the plan lacks the
// module) and a 401/403 (the role) are states, not errors, and stop asking.
// Workspace-neutral: each workspace's command center passes its own URL.

export type LivePollStatus = "off" | "loading" | "ready" | "error" | "locked" | "denied";

export type LivePoll<T> = {
	data: T | null;
	status: LivePollStatus;
	error: string | null;
	updatedAt: number | null;
	refreshing: boolean;
	refresh: () => void;
	/** Replaces what is on screen until the next answer (an optimistic change). */
	patch: (change: (current: T) => T) => void;
};

export const MIN_POLL_MS = 15_000;
/** SHIELD: live security views — the floor a live screen may opt into (its server read is cached for that long). */
export const LIVE_MIN_POLL_MS = 5_000;

type Body<T> = { data?: T; err?: string; code?: string };

/** `url` null turns it off. `resetKey` names whose data it is: a new key drops what is on screen. */
export function useLivePoll<T>(url: string | null, resetKey: string | null, options: { intervalMs: number; maxBackoffMs: number; paused: boolean; failed: string; minIntervalMs?: number }): LivePoll<T> {
	const { paused, failed } = options;
	// SHIELD: live security views — a live screen may ask every 5 s at the fastest; the rest keep 15 s.
	const floor = Math.max(LIVE_MIN_POLL_MS, options.minIntervalMs ?? MIN_POLL_MS);
	const interval = Math.max(floor, options.intervalMs);
	const maxBackoff = Math.max(interval, options.maxBackoffMs);
	const [data, setData] = useState<T | null>(null);
	const [status, setStatus] = useState<LivePollStatus>(url ? "loading" : "off");
	const [error, setError] = useState<string | null>(null);
	const [updatedAt, setUpdatedAt] = useState<number | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	const [nonce, setNonce] = useState(0);
	const request = useRef(0);
	const failures = useRef(0);
	const stopped = useRef(false);
	const scope = useRef<string | null>(null);

	const load = useCallback(
		async (target: string, id: number) => {
			setRefreshing(true);
			try {
				const response = await fetch(target, { method: "GET", headers: getRequestHeaders(), cache: "no-store" });
				let body: Body<T> = {};
				try {
					body = (await response.json()) as Body<T>;
				} catch {
					body = {};
				}
				if (id !== request.current) return;
				if (response.status === 402 || body.code === MODULE_REQUIRED_CODE) {
					stopped.current = true;
					setStatus("locked");
					setData(null);
					setError(body.err ?? null);
					return;
				}
				if (response.status === 401 || response.status === 403) {
					stopped.current = true;
					setStatus("denied");
					setData(null);
					// SHIELD: no reason given: null, so the screen says its own refusal (X_DENIED), not "could not be loaded".
					setError(body.err ?? null);
					return;
				}
				if (!response.ok || body.err || !body.data) throw new Error(body.err || failed);
				failures.current = 0;
				setData(body.data);
				setUpdatedAt(Date.now());
				setError(null);
				setStatus("ready");
			} catch (err) {
				if (id !== request.current) return;
				failures.current += 1;
				setError(err instanceof Error && err.message ? err.message : failed);
				setStatus("error");
			} finally {
				if (id === request.current) setRefreshing(false);
			}
		},
		[failed]
	);

	useEffect(() => {
		request.current += 1;
		failures.current = 0;
		stopped.current = false;
		const nextScope = url ? `${resetKey ?? ""}\u0000${url}` : null;
		const changed = nextScope !== scope.current;
		if (changed) {
			scope.current = nextScope;
			setData(null);
			setUpdatedAt(null);
			setError(null);
		}
		if (!url) {
			setStatus("off");
			setRefreshing(false);
			return;
		}
		setStatus((prev) => (!changed && (prev === "ready" || prev === "error") ? prev : "loading"));
		let timer: ReturnType<typeof setTimeout> | undefined;
		let done = false;
		let inFlight = false;
		const visible = () => typeof document === "undefined" || document.visibilityState === "visible";
		const tick = async (force = false) => {
			clearTimeout(timer);
			timer = undefined;
			if (done || inFlight) return;
			// Paused: one read when the view opens or changes, then none until resumed.
			if (visible() && (force || !paused)) {
				inFlight = true;
				try {
					await load(url, ++request.current);
				} finally {
					inFlight = false;
				}
			}
			if (done || stopped.current || paused) return;
			timer = setTimeout(() => void tick(), Math.min(maxBackoff, interval * 2 ** failures.current));
		};
		void tick(true);
		const onVisible = () => {
			if (!visible() || done || stopped.current || inFlight || paused) return;
			void tick();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			done = true;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [url, resetKey, nonce, load, paused, interval, maxBackoff]);

	const refresh = useCallback(() => setNonce((n) => n + 1), []);
	const patch = useCallback((change: (current: T) => T) => setData((current) => (current ? change(current) : current)), []);
	return { data, status, error, updatedAt, refreshing, refresh, patch };
}
