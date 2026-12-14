// SHIELD: business command centers — a small in-process cache for the reads
// behind each command center. They are business views read a few times an
// hour, and several of their parts are heavy ClickHouse reads, so a figure is
// kept for a short while per database config (never per person: what a
// person may see is worked out on each request, from the cached data).
//
// A failed read is not kept. The cache is bounded; the oldest entry goes first.
//
// With `staleMs`, an entry past its ttl but within ttl + staleMs is still
// served at once while one refresh runs in the background (stale while
// revalidate), so a page does not wait on every heavy read each time the ttl
// runs out. A failed refresh keeps the last good value until it ages out.
//
// With `failMs`, a failed first read is remembered as failed for that long, so
// a read that times out is not run again (and waited on) by every request.

type Entry = { at: number; ttl: number; stale: number; value: Promise<unknown>; settled: boolean; refreshing: boolean };

const MAX_ENTRIES = 500;
const entries = new Map<string, Entry>();

function store<T>(key: string, ttlMs: number, staleMs: number, value: Promise<T>, now: number, onFail: (entry: Entry) => void) {
	const entry: Entry = { at: now, ttl: ttlMs, stale: staleMs, value, settled: false, refreshing: false };
	entries.set(key, entry);
	value.then(
		() => {
			entry.settled = true;
		},
		() => {
			if (entries.get(key) === entry) onFail(entry);
		}
	);
	while (entries.size > MAX_ENTRIES) {
		const oldest = entries.keys().next().value;
		if (oldest === undefined) break;
		entries.delete(oldest);
	}
}

export function cached<T>(key: string, ttlMs: number, read: () => Promise<T>, now = Date.now(), staleMs = 0, failMs = 0): Promise<T> {
	// A failed read is dropped, or with failMs kept (as the rejection) for that long from when it started.
	const onFail = (entry: Entry) => {
		if (failMs <= 0) return void entries.delete(key);
		entry.ttl = failMs;
		entry.stale = 0;
	};
	const hit = entries.get(key);
	if (hit && now - hit.at < hit.ttl) return hit.value as Promise<T>;
	if (hit && hit.settled && now - hit.at < hit.ttl + hit.stale) {
		if (!hit.refreshing) {
			hit.refreshing = true;
			let next: Promise<T>;
			try {
				next = read();
			} catch (err) {
				next = Promise.reject(err);
			}
			next.then(
				() => {
					// Forgotten meanwhile (a change there): this read may predate it, so drop it.
					if (entries.get(key) === hit) store(key, ttlMs, staleMs, next, Date.now(), onFail);
				},
				() => {
					hit.refreshing = false;
				}
			);
		}
		return hit.value as Promise<T>;
	}
	let value: Promise<T>;
	try {
		value = read();
	} catch (err) {
		value = Promise.reject(err);
	}
	store(key, ttlMs, staleMs, value, now, onFail);
	return value;
}

/** Forget every entry whose key starts with `prefix` (a database config's, after a change there). */
export function forget(prefix: string) {
	for (const key of Array.from(entries.keys())) if (key.startsWith(prefix)) entries.delete(key);
}

/** For tests. */
export function clearCommandCenterCache() {
	entries.clear();
}
