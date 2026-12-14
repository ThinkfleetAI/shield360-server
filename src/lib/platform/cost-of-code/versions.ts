import type { VersionComparison, VersionRow, VersionStats } from "./types";

// Cost per request by build: for each service, the latest build against the
// one before it. Groundwork for the stage 2 deploy check, which adds a
// statistical test; this compares plain per-request means and says when
// either side served too few requests to read anything into the change.

export const VERSION_THRESHOLDS = {
	/** Requests each build must serve before the comparison counts. */
	minRequests: 30,
	/** Shortest stretch a build is taken to have run, for its request rate. */
	minActiveHours: 1,
};

const HOUR_MS = 3_600_000;

function stats(row: VersionRow): VersionStats {
	const requests = Math.max(row.requests, 0);
	const per = (value: number) => (requests > 0 ? value / requests : 0);
	return {
		...row,
		costPerRequest: per(row.cost),
		tokensPerRequest: per(row.inputTokens + row.outputTokens),
		callsPerRequest: per(row.calls),
	};
}

const pct = (now: number, before: number): number | null => (before > 0 ? (now - before) / before : null);

/** Requests per 30 days at the build's observed rate. */
function monthlyRequests(row: VersionRow): number {
	const first = Date.parse(row.firstSeen);
	const last = Date.parse(row.lastSeen);
	const spanMs = Number.isFinite(first) && Number.isFinite(last) ? Math.max(last - first, 0) : 0;
	const hours = Math.max(spanMs / HOUR_MS, VERSION_THRESHOLDS.minActiveHours);
	return (row.requests / hours) * 24 * 30;
}

/**
 * Builds are ordered by when they first appeared in the window: the newest
 * first appearance is the latest build. A build that was already running when
 * the window opened counts as appearing at the window start.
 */
export function compareVersions(rows: VersionRow[]): VersionComparison[] {
	const byService = new Map<string, VersionRow[]>();
	for (const row of rows) {
		if (!row.service || !row.version) continue;
		const list = byService.get(row.service) ?? [];
		list.push(row);
		byService.set(row.service, list);
	}
	const out: VersionComparison[] = [];
	for (const [service, list] of Array.from(byService.entries())) {
		const ordered = [...list].sort(
			(a, b) => Date.parse(b.firstSeen) - Date.parse(a.firstSeen) || b.requests - a.requests || a.version.localeCompare(b.version)
		);
		const latest = stats(ordered[0]);
		const previous = ordered[1] ? stats(ordered[1]) : null;
		const enoughTraffic =
			latest.requests >= VERSION_THRESHOLDS.minRequests && (previous ? previous.requests >= VERSION_THRESHOLDS.minRequests : false);
		const delta = previous
			? {
					costPerRequest: latest.costPerRequest - previous.costPerRequest,
					costPerRequestPct: pct(latest.costPerRequest, previous.costPerRequest),
					tokensPerRequest: latest.tokensPerRequest - previous.tokensPerRequest,
					tokensPerRequestPct: pct(latest.tokensPerRequest, previous.tokensPerRequest),
					callsPerRequest: latest.callsPerRequest - previous.callsPerRequest,
					callsPerRequestPct: pct(latest.callsPerRequest, previous.callsPerRequest),
					monthlyCost: (latest.costPerRequest - previous.costPerRequest) * monthlyRequests(latest),
				}
			: null;
		out.push({ service, latest, previous, enoughTraffic, delta, release: null });
	}
	// Biggest monthly increase first; services without a previous build last.
	return out.sort(
		(a, b) => (b.delta?.monthlyCost ?? -Infinity) - (a.delta?.monthlyCost ?? -Infinity) || a.service.localeCompare(b.service)
	);
}
