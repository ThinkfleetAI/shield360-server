"use client";

// SHIELD: query dashboards — one panel's data from POST /api/query, through
// the page's request queue (lib/query-dashboards/loading.ts: two at a time).
// A 429 is retried after a pause; when it persists the panel offers a retry.
// A refusal (402/403) is the panel's own state: the others still load.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import getMessage from "@/constants/messages";
import { panelRequest, type PanelQuery } from "@/lib/query-dashboards/definition";
import { isQueryDashboardError } from "@/lib/query-dashboards/errors";
import { RATE_LIMIT_RETRIES, panelStateOf, retryDelayMs, type PanelState, type RequestQueue } from "@/lib/query-dashboards/loading";
import { windowOf, type RangeId } from "@/lib/query-dashboards/time";
import type { QdVariable, VariableSelection } from "@/lib/query-dashboards/variables";

export type PanelDataInput = {
	query: PanelQuery;
	range: RangeId;
	variables: readonly QdVariable[];
	selection: VariableSelection;
	options: Record<string, readonly string[]>;
	/** Changes to load again (the refresh button). */
	refreshKey: number;
	queue: RequestQueue;
	/** Off: nothing is sent (an empty draft). */
	enabled?: boolean;
	/** Wait this long after the last change before sending (the live preview). */
	debounceMs?: number;
};

const sleep = (ms: number, signal: AbortSignal) =>
	new Promise<void>((resolve, reject) => {
		const timer = setTimeout(resolve, ms);
		signal.addEventListener("abort", () => {
			clearTimeout(timer);
			reject(new DOMException("Aborted", "AbortError"));
		});
	});

export function usePanelData({ query, range, variables, selection, options, refreshKey, queue, enabled = true, debounceMs = 0 }: PanelDataInput): { state: PanelState; retry: () => void } {
	const m = getMessage();
	const [state, setState] = useState<PanelState>({ status: "idle" });
	const [attempt, setAttempt] = useState(0);
	const abort = useRef<AbortController | null>(null);

	// The request body (or why it cannot be built), recomputed only when its inputs change.
	const request = useMemo(() => {
		try {
			return { body: panelRequest(query, windowOf(range, Date.now(), query.step), variables, selection, options), error: null as string | null };
		} catch (err) {
			return { body: null, error: isQueryDashboardError(err) ? err.message : m.QD_FAILED };
		}
		// refreshKey moves the window forward.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [JSON.stringify(query), range, JSON.stringify(variables), JSON.stringify(selection), JSON.stringify(options), refreshKey, attempt, m.QD_FAILED]);

	useEffect(() => {
		abort.current?.abort();
		if (!enabled) {
			setState({ status: "idle" });
			return;
		}
		if (!request.body) {
			setState({ status: "error", message: request.error ?? m.QD_FAILED });
			return;
		}
		const controller = new AbortController();
		abort.current = controller;
		setState({ status: "loading" });
		const body = JSON.stringify(request.body);
		(async () => {
			if (debounceMs) await sleep(debounceMs, controller.signal);
			for (let tries = 0; ; tries++) {
				const res = await queue.run(() => fetch("/api/query", { method: "POST", headers: { "content-type": "application/json" }, body, signal: controller.signal }), controller.signal);
				const json = await res.json().catch(() => ({}));
				const next = panelStateOf(res.status, json, m.QUERY_FAILED);
				if (next.status === "rate_limited" && tries < RATE_LIMIT_RETRIES) {
					await sleep(retryDelayMs(tries, res.headers.get("Retry-After")), controller.signal);
					continue;
				}
				if (!controller.signal.aborted) setState(next);
				return;
			}
		})().catch((err) => {
			if ((err as Error)?.name !== "AbortError" && !controller.signal.aborted) setState({ status: "error", message: m.QUERY_FAILED });
		});
		return () => controller.abort();
	}, [request, enabled, queue, debounceMs, m.QD_FAILED, m.QUERY_FAILED]);

	const retry = useCallback(() => setAttempt((a) => a + 1), []);
	return { state, retry };
}
