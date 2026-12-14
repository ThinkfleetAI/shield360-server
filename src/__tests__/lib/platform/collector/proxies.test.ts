/**
 * @jest-environment node
 */
// SHIELD: the connected AI proxies: enrolment plus each one's latest heartbeat.
jest.mock("@/lib/platform/collector/enrollment", () => ({ listCollectorDevices: jest.fn() }));
jest.mock("@/lib/platform/collector/queries", () => ({
	readCollector: jest.fn(),
	num: (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0),
}));

import { listCollectorDevices } from "@/lib/platform/collector/enrollment";
import { readCollector } from "@/lib/platform/collector/queries";
import { listProxies, proxyStatus } from "@/lib/platform/collector/proxies";

const NOW = Date.parse("2026-09-29T12:00:00Z");
const device = (id: string, kind: string, extra: Record<string, unknown> = {}) => ({
	id,
	hostname: kind === "proxy" ? `proxy:host-${id}` : `host-${id}`,
	username: "",
	osType: "linux",
	arch: "amd64",
	collectorVersion: "0.9.0",
	kind,
	enrolledAt: new Date("2026-09-01T00:00:00Z"),
	lastSeenAt: new Date(NOW - 60_000),
	revokedAt: null,
	installKeyName: null,
	...extra,
});

describe("proxyStatus", () => {
	it("is active within five minutes, stale after, never without a report, revoked first", () => {
		expect(proxyStatus(new Date(NOW - 4 * 60_000).toISOString(), null, NOW)).toBe("active");
		expect(proxyStatus(new Date(NOW - 6 * 60_000).toISOString(), null, NOW)).toBe("stale");
		expect(proxyStatus(null, null, NOW)).toBe("never");
		expect(proxyStatus(new Date(NOW).toISOString(), "2026-09-29T00:00:00Z", NOW)).toBe("revoked");
	});
});

describe("listProxies", () => {
	beforeEach(() => jest.clearAllMocks());

	it("lists proxy devices and machines running a proxy, with their heartbeat", async () => {
		(listCollectorDevices as jest.Mock).mockResolvedValue([
			device("p1", "proxy"),
			device("p2", "proxy", { lastSeenAt: new Date(NOW - 3600_000) }),
			device("m1", "machine"),
			device("m2", "machine"),
			device("b1", "browser"),
		]);
		(readCollector as jest.Mock).mockResolvedValue([
			{ collector_id: "p1", host_name: "gw-1", version: "1.4.0", policy_version: "abc123", policy_fetched_ms: NOW - 30_000, listen_mode: "remote", upstreams: "openai,anthropic", inspected: "12", blocked: "3", last_ms: NOW - 20_000 },
			{ collector_id: "m1", host_name: "laptop", version: "1.4.0", policy_version: "abc123", policy_fetched_ms: 0, listen_mode: "local", upstreams: "openai", inspected: 1, blocked: 0, last_ms: NOW - 10 * 60_000 },
		]);
		const { proxies, heartbeatsUnavailable } = await listProxies("db_1", NOW);
		expect(heartbeatsUnavailable).toBe(false);
		// Active first, then the most recently seen.
		expect(proxies.map((p) => p.id)).toEqual(["p1", "m1", "p2"]);
		const [p1, m1, p2] = proxies;
		expect(p1).toMatchObject({ hostname: "gw-1", version: "1.4.0", status: "active", policyVersion: "abc123", listenMode: "remote", upstreams: ["openai", "anthropic"], inspected: 12, blocked: 3, sharedEnrolment: false });
		expect(p1.policyFetchedAt).toBe(new Date(NOW - 30_000).toISOString());
		// No heartbeat: the enrolment's name without its prefix, stale by last-seen.
		expect(p2).toMatchObject({ hostname: "host-p2", version: "0.9.0", status: "stale", policyVersion: null });
		// A machine's last-seen is the collector's; only the proxy heartbeat counts.
		expect(m1).toMatchObject({ sharedEnrolment: true, status: "stale", policyFetchedAt: null });

		const query = (readCollector as jest.Mock).mock.calls[0][0] as string;
		expect((readCollector as jest.Mock).mock.calls[0][1]).toBe("db_1");
		expect(query).toContain("database_config_id = 'db_1'");
		expect(query).toContain("mode = 'proxy'");
		expect(query).toContain("shield360_collector_heartbeats");
	});

	it("still lists proxies when the heartbeat table cannot be read", async () => {
		(listCollectorDevices as jest.Mock).mockResolvedValue([device("p1", "proxy"), device("m1", "machine")]);
		(readCollector as jest.Mock).mockRejectedValue(new Error("UNKNOWN_TABLE"));
		const { proxies, heartbeatsUnavailable } = await listProxies("db_1", NOW);
		expect(heartbeatsUnavailable).toBe(true);
		expect(proxies.map((p) => p.id)).toEqual(["p1"]);
		expect(proxies[0].status).toBe("active");
	});

	it("puts revoked proxies last", async () => {
		(listCollectorDevices as jest.Mock).mockResolvedValue([device("r", "proxy", { revokedAt: new Date(NOW - 1000) }), device("a", "proxy")]);
		(readCollector as jest.Mock).mockResolvedValue([]);
		const { proxies } = await listProxies("db_1", NOW);
		expect(proxies.map((p) => [p.id, p.status])).toEqual([["a", "active"], ["r", "revoked"]]);
	});
});
