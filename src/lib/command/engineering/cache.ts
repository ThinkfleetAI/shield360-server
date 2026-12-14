// SHIELD: Engineering command center — a short shared cache for its reads.
//
// Prod ClickHouse is small, and everyone with the page open in one environment
// asks the same thing. An answer is kept for a few seconds per key, and a read
// already running is shared rather than started again. A key always starts
// with the data source (one ClickHouse database per project environment) and
// names the parts the caller's role reaches, so two callers share an answer
// only when they would read the same thing. A failed read is not kept.
// Per server process; bounded.

type Entry<T> = { at: number; value: Promise<T>; settled: boolean };

export class ShortCache {
	private readonly entries = new Map<string, Entry<unknown>>();

	constructor(
		private readonly ttlMs: number,
		private readonly maxEntries = 500
	) {}

	async get<T>(key: string, read: () => Promise<T>, now = Date.now()): Promise<T> {
		const hit = this.entries.get(key) as Entry<T> | undefined;
		if (hit && (!hit.settled || now - hit.at < this.ttlMs)) return hit.value;
		const entry: Entry<T> = { at: now, value: read(), settled: false };
		this.entries.delete(key);
		this.entries.set(key, entry as Entry<unknown>);
		this.trim();
		try {
			const value = await entry.value;
			entry.settled = true;
			entry.at = Date.now();
			return value;
		} catch (err) {
			if (this.entries.get(key) === (entry as Entry<unknown>)) this.entries.delete(key);
			throw err;
		}
	}

	clear() {
		this.entries.clear();
	}

	get size() {
		return this.entries.size;
	}

	private trim() {
		while (this.entries.size > this.maxEntries) {
			const oldest = this.entries.keys().next().value;
			if (oldest === undefined) return;
			this.entries.delete(oldest);
		}
	}
}

/** "now" parts: 15 seconds. Logs: 10 seconds. "code" parts: 5 minutes. */
export const ENG_CACHE_MS = { now: 15_000, logs: 10_000, code: 300_000 } as const;

export const nowCache = new ShortCache(ENG_CACHE_MS.now);
export const logsCache = new ShortCache(ENG_CACHE_MS.logs);
export const codeCache = new ShortCache(ENG_CACHE_MS.code);
