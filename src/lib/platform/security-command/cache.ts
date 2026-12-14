// SHIELD: Security command center — a short in-process cache, shared by every
// caller of one environment. Many analysts on the same screen cost one set of
// reads per TTL, and two requests that miss at once share one load. A failed
// load is not kept. Bounded: the oldest entries go first.

type Entry<T> = { at: number; value: T };

export class TtlCache {
	private readonly values = new Map<string, Entry<unknown>>();
	private readonly loading = new Map<string, Promise<unknown>>();

	constructor(private readonly maxEntries = 500) {}

	async get<T>(key: string, ttlMs: number, load: () => Promise<T>, now: () => number = Date.now): Promise<{ value: T; at: number }> {
		const hit = this.values.get(key) as Entry<T> | undefined;
		if (hit && now() - hit.at < ttlMs) return { value: hit.value, at: hit.at };
		const pending = this.loading.get(key) as Promise<T> | undefined;
		if (pending) {
			const value = await pending;
			return { value, at: (this.values.get(key)?.at as number | undefined) ?? now() };
		}
		const started = load();
		this.loading.set(key, started);
		try {
			const value = await started;
			const at = now();
			this.values.delete(key);
			this.values.set(key, { at, value });
			while (this.values.size > this.maxEntries) {
				const oldest = this.values.keys().next().value;
				if (oldest === undefined) break;
				this.values.delete(oldest);
			}
			return { value, at };
		} finally {
			this.loading.delete(key);
		}
	}

	/** Drops an environment's entries: an action changed what they hold. */
	invalidate(prefix: string) {
		for (const key of Array.from(this.values.keys())) if (key.startsWith(prefix)) this.values.delete(key);
	}

	clear() {
		this.values.clear();
		this.loading.clear();
	}
}

export const sccCache = new TtlCache();
