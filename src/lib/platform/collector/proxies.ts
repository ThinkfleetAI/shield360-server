import { listCollectorDevices, type CollectorDeviceSummary } from "@/lib/platform/collector/enrollment";
import { readCollector, num } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { PROXY_HEARTBEAT_MODE, PROXY_STALE_AFTER_MS, type ProxyRow, type ProxyStatus } from "@/lib/platform/collector/proxy-setup";

// SHIELD: the AI proxies connected to one environment, for the admin panel.
//
// Enrolment is the list: every device enrolled with kind "proxy". A proxy may
// also run on a machine whose collector is enrolled and use that enrolment;
// such a machine is listed too once it has sent a proxy heartbeat, marked as
// sharing the collector's enrolment (revoking it would stop the collector).
//
// What each proxy last reported comes from its heartbeat (mode "proxy",
// cli/internal/proxy/status.go): version, policy version and when it was
// fetched, local or remote, upstream names and counters. Names and counts
// only.

type HeartbeatRow = {
	collector_id: string;
	host_name: string;
	version: string;
	policy_version: string;
	policy_fetched_ms: number | string;
	listen_mode: string;
	upstreams: string;
	inspected: number | string;
	blocked: number | string;
	last_ms: number | string;
};

export type ProxyHeartbeat = {
	hostName: string;
	version: string;
	policyVersion: string;
	policyFetchedAt: string | null;
	listenMode: string;
	upstreams: string[];
	inspected: number;
	blocked: number;
	lastAt: string | null;
};

const HEARTBEAT_LOOKBACK_DAYS = 30;

const msToIso = (value: unknown): string | null => {
	const ms = num(value);
	return ms > 0 ? new Date(ms).toISOString() : null;
};

/** The latest proxy heartbeat of every device in the tenant, by device id. */
export async function readProxyHeartbeats(tenantId: string): Promise<Map<string, ProxyHeartbeat>> {
	const rows = await readCollector<HeartbeatRow>(
		`SELECT
			collector_id,
			argMax(host_name, timestamp) AS host_name,
			argMax(collector_version, timestamp) AS version,
			argMax(policy_version, timestamp) AS policy_version,
			toUnixTimestamp64Milli(argMax(policy_fetched_at, timestamp)) AS policy_fetched_ms,
			argMax(listen_mode, timestamp) AS listen_mode,
			argMax(upstreams, timestamp) AS upstreams,
			argMax(inspected, timestamp) AS inspected,
			argMax(blocked, timestamp) AS blocked,
			toUnixTimestamp64Milli(max(timestamp)) AS last_ms
		 FROM ${COLLECTOR_TABLES.heartbeats}
		 WHERE ${tenantPredicate(tenantId)}
		   AND mode = '${PROXY_HEARTBEAT_MODE}'
		   AND timestamp >= now() - INTERVAL ${HEARTBEAT_LOOKBACK_DAYS} DAY
		 GROUP BY collector_id
		 LIMIT 1000`,
		tenantId
	);
	const out = new Map<string, ProxyHeartbeat>();
	for (const r of rows) {
		if (!r.collector_id) continue;
		out.set(String(r.collector_id), {
			hostName: String(r.host_name ?? ""),
			version: String(r.version ?? ""),
			policyVersion: String(r.policy_version ?? ""),
			policyFetchedAt: msToIso(r.policy_fetched_ms),
			listenMode: String(r.listen_mode ?? ""),
			upstreams: String(r.upstreams ?? "")
				.split(",")
				.map((u) => u.trim())
				.filter(Boolean),
			inspected: num(r.inspected),
			blocked: num(r.blocked),
			lastAt: msToIso(r.last_ms),
		});
	}
	return out;
}

const iso = (value: Date | string | null | undefined): string | null =>
	value ? new Date(value).toISOString() : null;

/** active within five minutes, stale after, never when it has not reported, revoked when its token was. */
export function proxyStatus(lastSeenAt: string | null, revokedAt: string | null, now = Date.now()): ProxyStatus {
	if (revokedAt) return "revoked";
	if (!lastSeenAt) return "never";
	return now - new Date(lastSeenAt).getTime() <= PROXY_STALE_AFTER_MS ? "active" : "stale";
}

/** One device and its latest heartbeat as a row of the panel. */
export function proxyRow(device: CollectorDeviceSummary, beat: ProxyHeartbeat | undefined, now = Date.now()): ProxyRow {
	const seen = [iso(device.lastSeenAt), beat?.lastAt ?? null].filter((v): v is string => Boolean(v)).sort();
	// A proxy on a collector-enrolled machine shares the machine's last-seen,
	// which the collector refreshes too: only its own heartbeat says the proxy is up.
	const lastSeenAt = device.kind === "proxy" ? seen[seen.length - 1] ?? null : beat?.lastAt ?? null;
	const revokedAt = iso(device.revokedAt);
	return {
		id: device.id,
		hostname: beat?.hostName || device.hostname.replace(/^proxy:/, ""),
		version: beat?.version || device.collectorVersion,
		sharedEnrolment: device.kind !== "proxy",
		enrolledAt: iso(device.enrolledAt),
		lastSeenAt,
		revokedAt,
		status: proxyStatus(lastSeenAt, revokedAt, now),
		policyVersion: beat?.policyVersion || null,
		policyFetchedAt: beat?.policyFetchedAt ?? null,
		listenMode: beat?.listenMode || null,
		upstreams: beat?.upstreams ?? [],
		inspected: beat?.inspected ?? 0,
		blocked: beat?.blocked ?? 0,
	};
}

const STATUS_ORDER: Record<ProxyStatus, number> = { active: 0, stale: 1, never: 2, revoked: 3 };

/**
 * The environment's proxies. When the heartbeat table cannot be read (a
 * deployment whose collector tables are not created yet), devices are still
 * listed, without what they reported.
 */
export async function listProxies(tenantId: string, now = Date.now()): Promise<{ proxies: ProxyRow[]; heartbeatsUnavailable: boolean }> {
	const devices = await listCollectorDevices(tenantId);
	let beats = new Map<string, ProxyHeartbeat>();
	let heartbeatsUnavailable = false;
	try {
		beats = await readProxyHeartbeats(tenantId);
	} catch {
		heartbeatsUnavailable = true;
	}
	const proxies = devices
		.filter((d) => d.kind === "proxy" || (d.kind === "machine" && beats.has(d.id)))
		.map((d) => proxyRow(d, beats.get(d.id), now))
		.sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? ""));
	return { proxies, heartbeatsUnavailable };
}
