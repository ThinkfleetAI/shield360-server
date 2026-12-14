// SHIELD: query dashboards — how panels load their data.
//
// Production ClickHouse is small, so a dashboard never sends all its panels at
// once: requests go through one queue per page, two at a time. The engine's
// answers are cached for 15 s per person and request (lib/query/limits.ts),
// and windows end on a whole step (time.ts), so a refresh within the same
// step costs nothing. The engine limits each organization to 60 requests a
// minute; a 429 is retried after a pause, and shown as a friendly retry when
// it persists.
//
// Each panel's request is answered on its own: a viewer who does not hold a
// source sees that panel as "not in your plan" (402) or "no access" (403),
// and the other panels still render. Pure and client-safe.

export const PANEL_CONCURRENCY = 2;
export const RATE_LIMIT_RETRIES = 2;

export type QueueTask<T> = () => Promise<T>;

/** A first-in, first-out queue that runs at most `concurrency` tasks at a time. */
export function createRequestQueue(concurrency = PANEL_CONCURRENCY) {
	let running = 0;
	const waiting: (() => void)[] = [];
	const next = () => {
		if (running >= concurrency) return;
		const start = waiting.shift();
		if (start) start();
	};
	return {
		run<T>(task: QueueTask<T>, signal?: AbortSignal): Promise<T> {
			return new Promise<T>((resolve, reject) => {
				const start = () => {
					if (signal?.aborted) {
						reject(new DOMException("Aborted", "AbortError"));
						next();
						return;
					}
					running++;
					task()
						.then(resolve, reject)
						.finally(() => {
							running--;
							next();
						});
				};
				waiting.push(start);
				next();
			});
		},
		get active() {
			return running;
		},
		get pending() {
			return waiting.length;
		},
	};
}

export type RequestQueue = ReturnType<typeof createRequestQueue>;

/** How long to wait before retrying a 429: Retry-After when given (capped), else 2 s, 4 s, … */
export function retryDelayMs(attempt: number, retryAfter: string | null | undefined): number {
	const seconds = retryAfter ? Number(retryAfter) : NaN;
	if (Number.isFinite(seconds) && seconds > 0) return Math.min(30_000, seconds * 1000);
	return Math.min(30_000, 2000 * 2 ** attempt);
}

export type ResultValue = number | null | "NaN" | "+Inf" | "-Inf";
export type PanelData = { times: number[]; step: number; results: { name: string; kind: "query" | "formula"; expr: string; series: { labels: Record<string, string>; values: ResultValue[] }[] }[] };

export type PanelState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "ready"; data: PanelData }
	/** 402: the organization's plan does not include a source the panel reads. */
	| { status: "not_in_plan"; message: string }
	/** 403: the viewer's role or workspaces do not reach a source the panel reads. */
	| { status: "no_access"; message: string }
	| { status: "rate_limited"; message: string }
	| { status: "error"; message: string; ref?: string };

/** A panel's state from the engine's answer. */
export function panelStateOf(status: number, body: unknown, fallback: string): PanelState {
	const b = (body && typeof body === "object" ? body : {}) as { data?: PanelData; err?: string; code?: string; ref?: string };
	if (status >= 200 && status < 300 && b.data && Array.isArray(b.data.results)) return { status: "ready", data: b.data };
	const message = typeof b.err === "string" && b.err ? b.err : fallback;
	if (status === 402) return { status: "not_in_plan", message };
	if (status === 403) return { status: "no_access", message };
	if (status === 429) return { status: "rate_limited", message };
	return { status: "error", message, ...(typeof b.ref === "string" ? { ref: b.ref } : {}) };
}
