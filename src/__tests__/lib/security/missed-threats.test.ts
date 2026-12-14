/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — what people miss: each detector on rows its query
 * would return, the bounded SQL, and the scan (alerts through the existing
 * inbox with evidence links, failed detectors reported, no person named).
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockScan: { row: Record<string, any> | null } = { row: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		securityMissedThreatScan: {
			upsert: async ({ create }: any) => (mockScan.row ??= { lockedUntil: null, lastStartedAt: null, lastFinishedAt: null, findings: [], unavailable: [], ...create }),
			updateMany: async ({ data, where }: any) => {
				const r = mockScan.row!;
				if (r.lockedUntil && r.lockedUntil >= where.OR[1].lockedUntil.lt) return { count: 0 };
				Object.assign(r, data);
				return { count: 1 };
			},
			update: async ({ data }: any) => Object.assign(mockScan.row!, data),
			findUnique: async () => mockScan.row,
		},
	},
}));

import { detectCredentialStuffing, detectDrift, detectEnumeration, detectExfiltration, detectFirstSeen, THRESHOLDS } from "@/lib/security/missed-threats/detectors";
import { credentialStuffingQuery, driftQuery, enumerationQuery, exfiltrationQuery, firstSeenQuery, LIMIT, READ_SETTINGS } from "@/lib/security/missed-threats/queries";
import { getMissedThreats, scanMissedThreats } from "@/lib/security/missed-threats/scan";

const NOW = new Date("2026-11-19T12:00:00Z");
const W = { start: new Date(NOW.getTime() - 3_600_000), end: NOW };

describe("detectors", () => {
	it("finds slow distributed credential stuffing, not one loud brute-forcer", () => {
		const slow = Array.from({ length: 40 }, (_, i) => ({ app: "shop", route: "/api/login", network: `203.0.${i}.0`, failures: 4, successes: 0 }));
		const [f] = detectCredentialStuffing(slow, W);
		expect(f).toMatchObject({ detector: "credential_stuffing", app: "shop", subject: "/api/login" });
		expect(f.headline).toContain("160 failed sign-ins on /api/login from 40 different networks");
		expect(f.evidenceHref).toContain("/security/traces");
		// SHIELD: security drill-down — the traces open on the finding's window.
		expect(new URL(f.evidenceHref, "http://x").searchParams.get("ts")).toBe(f.window.start);
		expect(new URL(f.evidenceHref, "http://x").searchParams.get("te")).toBe(f.window.end);
		const loud = [{ app: "shop", route: "/api/login", network: "198.51.100.0", failures: 500, successes: 0 }];
		expect(detectCredentialStuffing(loud, W)).toEqual([]);
		const mostlyOk = slow.map((r) => ({ ...r, successes: 10 }));
		expect(detectCredentialStuffing(mostlyOk, W)).toEqual([]);
	});

	it("finds object-id enumeration when ids are refused or walked in sequence", () => {
		expect(detectEnumeration([{ app: "shop", route: "/api/orders/{id}", actor: "u:ab12", ids: 120, requests: 120, refused: 90, lowId: 0, highId: 0 }], W)[0].headline).toContain("signed-in user");
		expect(detectEnumeration([{ app: "shop", route: "/api/orders/{id}", actor: "n:203.0.113.0", ids: 300, requests: 300, refused: 0, lowId: 1000, highId: 1299 }], W)[0].severity).toBe("critical");
		expect(detectEnumeration([{ app: "shop", route: "/api/orders/{id}", actor: "n:x", ids: 60, requests: 600, refused: 10, lowId: 5, highId: 90000 }], W)).toEqual([]);
	});

	it("finds gradual exfiltration far above everyone else, spread over hours", () => {
		const big = { app: "shop", actor: "n:203.0.113.0", bytes: 2 * 1024 ** 3, requests: 5000, hours: 18, p95: 5 * 1024 ** 2, actors: 300 };
		expect(detectExfiltration([big], W)[0]).toMatchObject({ severity: "critical" });
		expect(detectExfiltration([{ ...big, hours: 1 }], W)).toEqual([]);
		expect(detectExfiltration([{ ...big, p95: 1024 ** 3 }], W)).toEqual([]);
	});

	it("reports new endpoints and destinations above a floor, and route drift", () => {
		expect(detectFirstSeen("new_destination", [{ app: "shop", subject: "paste.example", requests: 9, bytesOut: 50 * 1048576 }], W)[0]).toMatchObject({ severity: "warning", evidenceHref: "/telemetry/external-apis" });
		expect(detectFirstSeen("new_endpoint", [{ app: "shop", subject: "/debug", requests: THRESHOLDS.new_endpoint.minRequests - 1 }], W)).toEqual([]);
		const [d] = detectDrift([{ app: "shop", route: "/api/search", n1: 200, n0: 4000, e1: 80, e0: 40, p1: 900, p0: 200, b1: 10, b0: 10, c1: 30 }], W);
		expect(d.headline).toBe("shop /api/search changed in the last hour: errors from 1% to 40%, slowest 5% from 200 ms to 900 ms.");
	});
});

describe("bounded SQL", () => {
	it("every query is one grouped, limited read with bound values", () => {
		const since = new Date(NOW.getTime() - 3_600_000);
		for (const q of [credentialStuffingQuery("t", since, NOW), enumerationQuery("t", since, NOW), exfiltrationQuery("t", since, NOW), firstSeenQuery("t", "route", since, NOW, since), firstSeenQuery("t", "destination", since, NOW, since), driftQuery("t", since, since, NOW)]) {
			expect(q.sql).toMatch(/LIMIT \d+/);
			expect(q.sql).toContain("{p_since:Int64}");
			expect(q.params.p_since).toBe(since.getTime());
		}
		expect(enumerationQuery("t", since, NOW).sql).toContain(`LIMIT ${LIMIT}`);
		// A signed-in user is hashed inside ClickHouse; an address is cut to its network.
		expect(enumerationQuery("t", since, NOW).sql).toContain("SHA256");
		expect(READ_SETTINGS.max_execution_time).toBeLessThanOrEqual(10);
	});
});

describe("the scan", () => {
	beforeEach(() => (mockScan.row = null));
	const target = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "db_a" };

	it("raises findings as alerts with their evidence, keeps going when a detector fails, and says which", async () => {
		const emit = jest.fn(async () => undefined);
		const reader = jest.fn(async (_db: string, build: (t: string) => { sql: string }) => {
			const sql = build("otel_traces").sql;
			if (sql.includes("quantileExact")) throw Object.assign(new Error("slow"), { name: "TimeoutError" });
			if (sql.includes("{p_auth:String}")) return Array.from({ length: 40 }, (_, i) => ({ app: "shop", route: "/api/login", network: `203.0.${i}.0`, failures: 4, successes: 0 }));
			return [];
		});
		const out = await scanMissedThreats(target, { now: NOW, reader, emit });
		expect(out).toEqual({ status: "ok", findings: 1, alerts: 1, unavailable: 1 });
		expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: "security.missed.credential_stuffing", link: expect.stringContaining("/security/traces"), dedupeKey: expect.stringMatching(/^missed:credential_stuffing:/) }));
		const alert = JSON.stringify((emit.mock.calls as unknown[][])[0][0]);
		expect(alert).not.toMatch(/203\.0\.\d+\.0/);
		const view = await getMissedThreats("db_a");
		expect(view.findings).toHaveLength(1);
		expect(view.unavailable).toEqual([{ detector: "gradual_exfiltration", reason: "timeout" }]);
		expect(view.headline).toContain("1 thing people would likely miss");
	});

	it("holds a lease so two workers never scan the same environment", async () => {
		await scanMissedThreats(target, { now: NOW, reader: async () => [], emit: async () => undefined });
		mockScan.row!.lockedUntil = new Date(NOW.getTime() + 60_000);
		await expect(scanMissedThreats(target, { now: NOW, reader: async () => [], emit: async () => undefined })).resolves.toEqual({ status: "busy" });
	});

	it("says it has not run yet instead of showing an empty all-clear", async () => {
		await expect(getMissedThreats("db_new")).resolves.toMatchObject({ scannedAt: null, findings: [], headline: expect.stringContaining("not run here yet") });
	});
});
