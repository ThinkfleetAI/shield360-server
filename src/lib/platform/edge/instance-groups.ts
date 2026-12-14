import type { EdgeInstanceRow, EdgeRoute } from "@/lib/platform/edge/store";

// SHIELD: Edge instances page — the enrolled instances grouped by deployment.
// Browser-safe and pure.
//
// Every Edge pod restart or deploy enrolls a new instance under the same name,
// so one deployment collects many rows over time. The page shows one group per
// name: the pods that are live now, and the dead ones folded away as "old".
//
//   live   active, or stale/never for at most an hour (a pod restarting)
//   old    revoked, or stale/never for more than an hour
//
// "Clear old instances" revokes the stale and never-reported ones whose last
// sign of life (last heartbeat, else enrollment) is more than a day old.

const HOUR_MS = 60 * 60 * 1000;
/** Stale or never-reported for longer than this, an instance is old and folded away. */
export const EDGE_OLD_AFTER_MS = HOUR_MS;
/** "Clear old instances" revokes stale instances silent for longer than this. */
export const EDGE_CLEAR_AFTER_HOURS = 24;
export const EDGE_CLEAR_AFTER_MS = EDGE_CLEAR_AFTER_HOURS * HOUR_MS;

export type EdgeGroupHealth = "ok" | "degraded" | "unknown";

export type EdgeInstanceGroup = {
	name: string;
	/** Active pods, then recently stale or starting ones; newest first. */
	live: EdgeInstanceRow[];
	/** Revoked, or stale/never for more than an hour; newest first. */
	old: EdgeInstanceRow[];
	/** Active pods. */
	running: number;
	/** The versions the live pods run (else the newest old one's), sorted. */
	versions: string[];
	mixedVersions: boolean;
	/** The worst health among running pods; null when none is running. */
	health: EdgeGroupHealth | null;
	/** The newest heartbeat of any instance in the group. */
	lastSeenAt: string | null;
	/** Summed over live pods. */
	requests: number;
	blocked: number;
	/** The routes the live pods serve (else the newest old one's), once each, by name. */
	routes: EdgeRoute[];
};

const time = (iso: string | null | undefined) => {
	const t = iso ? new Date(iso).getTime() : NaN;
	return Number.isFinite(t) ? t : null;
};

/** The instance's last sign of life: its last heartbeat, else its enrollment. */
export function lastSignOfLife(row: Pick<EdgeInstanceRow, "lastSeenAt" | "enrolledAt">): number | null {
	return time(row.lastSeenAt) ?? time(row.enrolledAt);
}

/** Revoked, or silent for more than an hour. */
export function isOldEdgeInstance(row: EdgeInstanceRow, now = Date.now()): boolean {
	if (row.status === "revoked") return true;
	if (row.status === "active") return false;
	const seen = lastSignOfLife(row);
	return seen === null || now - seen > EDGE_OLD_AFTER_MS;
}

/** Not revoked and silent for more than a day: what "Clear old instances" revokes. */
export function isClearableEdgeInstance(row: EdgeInstanceRow, now = Date.now()): boolean {
	if (row.status !== "stale" && row.status !== "never") return false;
	const seen = lastSignOfLife(row);
	return seen === null || now - seen > EDGE_CLEAR_AFTER_MS;
}

export function countClearableEdgeInstances(rows: EdgeInstanceRow[], now = Date.now()): number {
	return rows.reduce((n, r) => n + (isClearableEdgeInstance(r, now) ? 1 : 0), 0);
}

const HEALTH_RANK: Record<EdgeGroupHealth, number> = { ok: 0, unknown: 1, degraded: 2 };
const healthOf = (h: string): EdgeGroupHealth => (h === "ok" || h === "degraded" ? h : "unknown");
const STATUS_RANK: Record<string, number> = { active: 0, stale: 1, never: 2, revoked: 3 };
const newestFirst = (a: EdgeInstanceRow, b: EdgeInstanceRow) => (lastSignOfLife(b) ?? 0) - (lastSignOfLife(a) ?? 0);

function unionRoutes(rows: EdgeInstanceRow[]): EdgeRoute[] {
	const byName = new Map<string, EdgeRoute>();
	for (const row of rows) for (const r of row.routes) if (r.name && !byName.has(r.name)) byName.set(r.name, r);
	return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
}

function groupOf(name: string, rows: EdgeInstanceRow[], now: number): EdgeInstanceGroup {
	const live: EdgeInstanceRow[] = [];
	const old: EdgeInstanceRow[] = [];
	for (const r of rows) (isOldEdgeInstance(r, now) ? old : live).push(r);
	live.sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || newestFirst(a, b));
	old.sort(newestFirst);
	const running = live.filter((r) => r.status === "active");
	// With nothing live, describe the deployment by the instance seen last.
	const described = live.length ? live : old.slice(0, 1);
	const versions = Array.from(new Set(described.map((r) => r.version).filter(Boolean))).sort();
	let health: EdgeGroupHealth | null = null;
	for (const r of running) {
		const h = healthOf(r.health);
		if (health === null || HEALTH_RANK[h] > HEALTH_RANK[health]) health = h;
	}
	let lastSeen: number | null = null;
	let lastSeenAt: string | null = null;
	for (const r of rows) {
		const t = time(r.lastSeenAt);
		if (t !== null && (lastSeen === null || t > lastSeen)) {
			lastSeen = t;
			lastSeenAt = r.lastSeenAt;
		}
	}
	return {
		name,
		live,
		old,
		running: running.length,
		versions,
		mixedVersions: versions.length > 1,
		health,
		lastSeenAt,
		requests: live.reduce((n, r) => n + (r.counters.requests ?? 0), 0),
		blocked: live.reduce((n, r) => n + (r.counters.blocked ?? 0), 0),
		routes: unionRoutes(described),
	};
}

/** The instances by name: groups with running pods first, then the most recently seen, then by name. */
export function groupEdgeInstances(rows: EdgeInstanceRow[], now = Date.now()): EdgeInstanceGroup[] {
	const byName = new Map<string, EdgeInstanceRow[]>();
	for (const r of rows) {
		const list = byName.get(r.name);
		if (list) list.push(r);
		else byName.set(r.name, [r]);
	}
	return Array.from(byName, ([name, list]) => groupOf(name, list, now)).sort(
		(a, b) => Number(b.running > 0) - Number(a.running > 0) || (time(b.lastSeenAt) ?? 0) - (time(a.lastSeenAt) ?? 0) || a.name.localeCompare(b.name)
	);
}
