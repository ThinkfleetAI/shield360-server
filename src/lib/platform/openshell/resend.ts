import Redis from "ioredis";
import { isOpenShellSpanName } from "@/lib/platform/openshell/attributes";

// SHIELD: NVIDIA OpenShell — a re-sent batch is written once.
//
// The collector re-reads and re-sends OpenShell events when it did not hear
// that a batch was accepted: its request timed out after the platform wrote
// the rows, or a later batch of the same pass failed. otel_traces keeps every
// row it is given, so without this a resend is a duplicate decision in every
// count, alert and export.
//
// Span ids are derived from the event (cli/internal/collector/openshell,
// spans.go), so a resend carries the same ids. The device OTLP route asks
// which of a request's OpenShell spans it already wrote for this tenant and
// machine, drops those, and remembers the rest only once the write (or the
// forward to the bundled collector) succeeded: a failed write is written on
// the retry. The memory is in Redis, shared by every pod, for a day — longer
// than the collector ever holds a batch back. Without REDIS_URL it is this
// process's, as the rate limiter's is. If Redis cannot be reached nothing is
// dropped: a duplicate is better than a lost decision.

/** How long a written span is remembered. */
export const RESEND_WINDOW_MS = 24 * 60 * 60 * 1000;
/** Spans looked up per request, at most; the collector sends 200. */
const MAX_LOOKUPS = 5000;

export interface SeenStore {
	/** Which of the keys were remembered, in order. */
	seen(keys: string[]): Promise<boolean[]>;
	remember(keys: string[], ttlMs: number): Promise<void>;
}

export class RedisSeenStore implements SeenStore {
	constructor(private readonly redis: Redis, private readonly prefix = "shield360:openshell:span:") {}

	async seen(keys: string[]): Promise<boolean[]> {
		if (!keys.length) return [];
		const values = await this.redis.mget(...keys.map((k) => this.prefix + k));
		return values.map((v) => v !== null);
	}

	async remember(keys: string[], ttlMs: number): Promise<void> {
		if (!keys.length) return;
		const pipeline = this.redis.pipeline();
		for (const k of keys) pipeline.set(this.prefix + k, "1", "PX", ttlMs);
		await pipeline.exec();
	}
}

/** This process's memory, bounded. Correct only with one process. */
export class MemorySeenStore implements SeenStore {
	private readonly expiry = new Map<string, number>();
	constructor(private readonly max = 200_000) {}

	async seen(keys: string[]): Promise<boolean[]> {
		const now = Date.now();
		return keys.map((k) => (this.expiry.get(k) ?? 0) > now);
	}

	async remember(all: string[], ttlMs: number): Promise<void> {
		const now = Date.now();
		const keys = all.length > this.max ? all.slice(-this.max) : all;
		if (this.expiry.size + keys.length > this.max) {
			this.expiry.forEach((at, k) => {
				if (at <= now) this.expiry.delete(k);
			});
			// Still full: the oldest go first (a Map keeps insertion order).
			for (const k of Array.from(this.expiry.keys())) {
				if (this.expiry.size + keys.length <= this.max) break;
				this.expiry.delete(k);
			}
		}
		for (const k of keys) this.expiry.set(k, now + ttlMs);
	}
}

let shared: SeenStore | undefined;

/** The store this process uses; failures are the caller's to absorb. */
export function getSeenStore(): SeenStore {
	if (shared) return shared;
	const url = process.env.REDIS_URL;
	if (!url) {
		shared = new MemorySeenStore();
		return shared;
	}
	const redis = new Redis(url, { maxRetriesPerRequest: 1, enableOfflineQueue: false, lazyConnect: false });
	redis.on("error", () => {
		// Absorbed per call below.
	});
	shared = new RedisSeenStore(redis);
	return shared;
}

/** For tests. */
export function setSeenStore(store: SeenStore | undefined): void {
	shared = store;
}

type Obj = Record<string, unknown>;
const list = (value: unknown): Obj[] => (Array.isArray(value) ? (value as Obj[]) : []);

const ID = /^[0-9A-Za-z+/=_-]{8,64}$/;

/**
 * For one request from one machine: `prepare` drops the OpenShell spans this
 * tenant and machine already wrote, and `written` remembers the ones that
 * were kept, once the caller has written or forwarded them.
 */
export function openShellResend(tenantId: string, collectorId: string, store: SeenStore = getSeenStore()) {
	let kept: string[] = [];
	const keyOf = (span: Obj) => {
		const trace = typeof span.traceId === "string" ? span.traceId : "";
		const spanId = typeof span.spanId === "string" ? span.spanId : "";
		return ID.test(trace) && ID.test(spanId) ? `${tenantId}:${collectorId}:${trace}:${spanId}` : "";
	};
	return {
		async prepare(request: Obj): Promise<void> {
			const candidates: { scope: Obj; span: Obj; key: string }[] = [];
			for (const rs of list(request.resourceSpans)) {
				for (const scope of list(rs?.scopeSpans)) {
					for (const span of list(scope?.spans)) {
						if (!isOpenShellSpanName(span?.name)) continue;
						const key = keyOf(span);
						if (key && candidates.length < MAX_LOOKUPS) candidates.push({ scope, span, key });
					}
				}
			}
			if (!candidates.length) return;
			let seen: boolean[];
			try {
				seen = await store.seen(candidates.map((c) => c.key));
			} catch (err) {
				console.warn(`OpenShell resend check unavailable, writing as sent: ${err instanceof Error ? err.message : String(err)}`);
				kept = candidates.map((c) => c.key);
				return;
			}
			const drop = new Set<Obj>();
			candidates.forEach((c, i) => (seen[i] ? drop.add(c.span) : kept.push(c.key)));
			if (!drop.size) return;
			for (const rs of list(request.resourceSpans)) {
				for (const scope of list(rs?.scopeSpans)) {
					if (Array.isArray(scope.spans)) scope.spans = (scope.spans as Obj[]).filter((s) => !drop.has(s));
				}
			}
		},
		async written(): Promise<void> {
			if (!kept.length) return;
			const keys = kept;
			kept = [];
			try {
				await store.remember(keys, RESEND_WINDOW_MS);
			} catch (err) {
				console.warn(`OpenShell resend memory unavailable: ${err instanceof Error ? err.message : String(err)}`);
			}
		},
	};
}
