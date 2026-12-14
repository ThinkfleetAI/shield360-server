"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import getMessage from "@/constants/messages";
import { MODULE_REQUIRED_CODE } from "@/lib/modules/catalog";
import { COMMAND_MAX_BACKOFF_MS, COMMAND_POLL_MS } from "@/lib/command/view";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: Command — one summary, asked again every COMMAND_POLL_MS while the
// tab is visible. The last good answer stays on screen while the next one
// loads or fails. A 402 (the plan lacks the module) and a 403 (the role may
// not see it) are states, not errors, and stop the polling: asking again will
// not change them. Plain fetch rather than getData, so a 402 here shows the
// panel's own upgrade note instead of opening the upgrade prompt every poll.

export type CommandPollStatus = "off" | "loading" | "ready" | "error" | "locked" | "denied";

export type CommandPoll<T> = {
	data: T | null;
	status: CommandPollStatus;
	/** The server's sentence for an error or a refusal. */
	error: string | null;
	/** When the data on screen was answered (ms since epoch). */
	updatedAt: number | null;
	/** A request is in flight while earlier data is on screen. */
	refreshing: boolean;
	refresh: () => void;
};

type Body<T> = { data?: T; err?: string; code?: string };

async function readBody<T>(response: Response): Promise<Body<T>> {
	try {
		return (await response.json()) as Body<T>;
	} catch {
		return {};
	}
}

/**
 * `url` null turns the poll off (no request). `resetKey` names whose data it
 * is (the organization). When either changes, what is on screen is dropped
 * and the status goes back to loading, so another project's, window's or
 * organization's rows never show under the new filter, even if the new
 * request fails.
 */
export function useCommandPoll<T>(url: string | null, resetKey: string | null, intervalMs: number = COMMAND_POLL_MS): CommandPoll<T> {
	// SHIELD: Engineering command center — each summary has its own pace; never faster than every 15 s.
	const every = Math.max(15_000, intervalMs);
	const [data, setData] = useState<T | null>(null);
	const [status, setStatus] = useState<CommandPollStatus>(url ? "loading" : "off");
	const [error, setError] = useState<string | null>(null);
	const [updatedAt, setUpdatedAt] = useState<number | null>(null);
	const [refreshing, setRefreshing] = useState(false);
	// The sequence id of the latest request: an answer with an older one is dropped.
	const request = useRef(0);
	const failures = useRef(0);
	const stopped = useRef(false);
	const [nonce, setNonce] = useState(0);
	// What the data on screen was asked for; a new scope never shows the old one's rows.
	const scope = useRef<string | null>(null);

	const load = useCallback(async (target: string, id: number) => {
		setRefreshing(true);
		try {
			const response = await fetch(target, { method: "GET", headers: getRequestHeaders(), cache: "no-store" });
			const body = await readBody<T>(response);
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
				setError(body.err ?? getMessage().COMMAND_ERROR_LOAD_FAILED);
				return;
			}
			if (!response.ok || body.err || !body.data) throw new Error(body.err || getMessage().COMMAND_ERROR_LOAD_FAILED);
			failures.current = 0;
			setData(body.data);
			setUpdatedAt(Date.now());
			setError(null);
			setStatus("ready");
		} catch (err) {
			if (id !== request.current) return;
			failures.current += 1;
			const message = err instanceof Error && err.message ? err.message : getMessage().COMMAND_ERROR_LOAD_FAILED;
			setError(message);
			setStatus("error");
		} finally {
			if (id === request.current) setRefreshing(false);
		}
	}, []);

	useEffect(() => {
		request.current += 1;
		failures.current = 0;
		stopped.current = false;
		const nextScope = url ? `${resetKey ?? ""}\u0000${url}` : null;
		const scopeChanged = nextScope !== scope.current;
		if (scopeChanged) {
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
		// A manual refresh keeps what is on screen; a new scope starts from loading.
		setStatus((prev) => (!scopeChanged && (prev === "ready" || prev === "error") ? prev : "loading"));
		let timer: ReturnType<typeof setTimeout> | undefined;
		let done = false;
		let inFlight = false;
		const visible = () => typeof document === "undefined" || document.visibilityState === "visible";
		// One loop: at most one timer and one request at a time.
		const tick = async () => {
			clearTimeout(timer);
			timer = undefined;
			if (done || inFlight) return;
			if (visible()) {
				inFlight = true;
				try {
					await load(url, ++request.current);
				} finally {
					inFlight = false;
				}
			}
			if (done || stopped.current) return;
			const delay = Math.min(Math.max(COMMAND_MAX_BACKOFF_MS, every), every * 2 ** failures.current);
			clearTimeout(timer);
			timer = setTimeout(tick, delay);
		};
		tick();
		const onVisible = () => {
			if (!visible() || done || stopped.current || inFlight) return;
			tick();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			done = true;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [url, resetKey, nonce, load, every]);

	const refresh = useCallback(() => setNonce((n) => n + 1), []);

	return { data, status, error, updatedAt, refreshing, refresh };
}
