"use client";

// SHIELD: log triage — one read for a Groups, Patterns or Triage view: the
// list's own body POSTed to the view's route, the previous read aborted when
// the body changes. Live tail moves the range every few seconds; the views
// scan more than the list, so a range that only slides is read again at most
// once a minute (the key rounds a custom range to the minute).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import getMessage from "@/constants/messages";

export type ModeQuery<T> = { state: "idle" | "loading" | "error" | "ready"; data: T | null; error: string | null; retry: () => void };

const MINUTE = 60_000;
const minute = (value: unknown) => {
	const t = new Date(value as string).getTime();
	return Number.isFinite(t) ? Math.floor(t / MINUTE) : String(value ?? "");
};

/** What decides whether a view reads again: the filters, and the range to the minute. */
export function modeQueryKey(body: Record<string, unknown> | null): string | null {
	if (!body) return null;
	const { timeLimit, ...rest } = body as { timeLimit?: { type?: unknown; start?: unknown; end?: unknown } };
	const range = timeLimit ? [timeLimit.type, minute(timeLimit.start), minute(timeLimit.end)] : null;
	return JSON.stringify([rest, range]);
}

export function useModeQuery<T>(url: string, body: Record<string, unknown> | null): ModeQuery<T> {
	const [result, setResult] = useState<Omit<ModeQuery<T>, "retry">>({ state: "idle", data: null, error: null });
	const [nonce, setNonce] = useState(0);
	const key = useMemo(() => modeQueryKey(body), [body]);
	const bodyRef = useRef(body);
	bodyRef.current = body;

	useEffect(() => {
		if (key === null || !bodyRef.current) return;
		const controller = new AbortController();
		setResult((r) => ({ state: "loading", data: r.data, error: null }));
		fetch(url, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(bodyRef.current),
			signal: controller.signal,
		})
			.then(async (res) => {
				const json = await res.json().catch(() => ({}));
				if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().OBSERVABILITY_NO_SERVER_CONNECTION);
				setResult({ state: "ready", data: json as T, error: null });
			})
			.catch((err: unknown) => {
				if (controller.signal.aborted) return;
				setResult({ state: "error", data: null, error: err instanceof Error ? err.message : String(err) });
			});
		return () => controller.abort();
	}, [url, key, nonce]);

	const retry = useCallback(() => setNonce((n) => n + 1), []);
	return { ...result, retry };
}
