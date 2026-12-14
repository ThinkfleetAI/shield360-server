/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — what people miss: per-environment thresholds. The
 * defaults stand where nothing changed; a stored value outside its bounds or
 * for a field this version does not know is ignored; a save is strict; only
 * what differs from the defaults is stored; the detectors and the scan use
 * the environment's own thresholds.
 */
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockScan: { row: Record<string, any> | null; upserts: any[] } = { row: null, upserts: [] };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		securityMissedThreatScan: {
			upsert: async (args: any) => {
				mockScan.upserts.push(args);
				if (!mockScan.row) mockScan.row = { lockedUntil: null, lastStartedAt: null, thresholds: {}, findings: [], unavailable: [], ...args.create };
				else Object.assign(mockScan.row, args.update);
				return mockScan.row;
			},
			updateMany: async ({ data }: any) => {
				Object.assign(mockScan.row!, data);
				return { count: 1 };
			},
			update: async ({ data }: any) => Object.assign(mockScan.row!, data),
			findUnique: async () => mockScan.row,
		},
	},
}));

import { detectCredentialStuffing, detectFirstSeen, THRESHOLDS } from "@/lib/security/missed-threats/detectors";
import { getMissedThreatThresholds, saveMissedThreatThresholds, scanMissedThreats } from "@/lib/security/missed-threats/scan";
import { DEFAULT_THRESHOLDS, overridesOf, parseThresholdsInput, resolveThresholds, THRESHOLD_BOUNDS, withinBounds } from "@/lib/security/missed-threats/settings";
import { DETECTORS } from "@/lib/security/missed-threats/types";

const NOW = new Date("2026-11-20T12:00:00Z");
const W = { start: new Date(NOW.getTime() - 3_600_000), end: NOW };
const target = { organisationId: "org_a", projectId: "p_a", databaseConfigId: "db_a" };

beforeEach(() => {
	mockScan.row = null;
	mockScan.upserts = [];
});

describe("defaults and bounds", () => {
	it("cover every detector, and every default is within its own bounds", () => {
		expect(Object.keys(DEFAULT_THRESHOLDS).sort()).toEqual([...DETECTORS].sort());
		for (const d of DETECTORS) {
			const defaults = DEFAULT_THRESHOLDS[d] as Record<string, number>;
			const bounds = THRESHOLD_BOUNDS[d] as Record<string, { min: number; max: number; integer: boolean }>;
			expect(Object.keys(bounds).sort()).toEqual(Object.keys(defaults).sort());
			for (const [field, value] of Object.entries(defaults)) expect(withinBounds(bounds[field], value)).toBe(true);
		}
		expect(THRESHOLDS).toBe(DEFAULT_THRESHOLDS);
	});

	it("never go below what the queries already filter on", () => {
		// enumerationQuery: HAVING ids >= 20.
		expect(THRESHOLD_BOUNDS.object_enumeration.minIds.min).toBeGreaterThanOrEqual(20);
	});
});

describe("resolveThresholds", () => {
	it("is the defaults for nothing stored, or anything that is not an object", () => {
		for (const stored of [null, undefined, {}, [], "x", 3]) expect(resolveThresholds(stored)).toEqual(DEFAULT_THRESHOLDS);
	});

	it("applies valid overrides and ignores out-of-bounds values, wrong types and unknown fields", () => {
		const t = resolveThresholds({
			credential_stuffing: { minFailures: 300, minNetworks: 1, maxPerNetwork: "5", minFailureRatio: 0.9, extra: 4 },
			new_endpoint: { minRequests: 2.5 },
			made_up: { minRequests: 1 },
		});
		expect(t.credential_stuffing).toEqual({ ...DEFAULT_THRESHOLDS.credential_stuffing, minFailures: 300, minFailureRatio: 0.9 });
		expect(t.new_endpoint.minRequests).toBe(DEFAULT_THRESHOLDS.new_endpoint.minRequests);
		expect(t).not.toHaveProperty("made_up");
	});

	it("returns a copy: changing it never changes the defaults", () => {
		const t = resolveThresholds({});
		t.route_drift.minErrors = 1;
		expect(DEFAULT_THRESHOLDS.route_drift.minErrors).toBe(20);
	});
});

describe("parseThresholdsInput", () => {
	it("keeps the defaults for what is left out", () => {
		const out = parseThresholdsInput({ thresholds: { route_drift: { minErrors: 50 } } });
		expect(out).toEqual({ ok: true, thresholds: { ...DEFAULT_THRESHOLDS, route_drift: { ...DEFAULT_THRESHOLDS.route_drift, minErrors: 50 } } });
	});

	it.each([
		[null, "thresholds"],
		[{}, "thresholds"],
		[{ thresholds: [] }, "thresholds"],
		[{ thresholds: { made_up: {} } }, "made_up"],
		[{ thresholds: { route_drift: [] } }, "route_drift"],
		[{ thresholds: { route_drift: { extra: 1 } } }, "route_drift.extra"],
		[{ thresholds: { route_drift: { minErrors: 0 } } }, "route_drift.minErrors"],
		[{ thresholds: { route_drift: { minErrors: 2.5 } } }, "route_drift.minErrors"],
		[{ thresholds: { route_drift: { errorRateJump: 2 } } }, "route_drift.errorRateJump"],
		[{ thresholds: { route_drift: { minErrors: "50" } } }, "route_drift.minErrors"],
		[{ thresholds: { route_drift: { minErrors: Number.NaN } } }, "route_drift.minErrors"],
	])("refuses %j, naming %s", (body, field) => {
		expect(parseThresholdsInput(body)).toEqual({ ok: false, field });
	});
});

describe("overridesOf", () => {
	it("stores only what differs from the defaults", () => {
		const t = resolveThresholds({ new_destination: { minRequests: 50 } });
		expect(overridesOf(t)).toEqual({ new_destination: { minRequests: 50 } });
		expect(overridesOf(resolveThresholds({}))).toEqual({});
	});
});

describe("the detectors use the environment's thresholds", () => {
	it("a lower minimum finds what the default would not", () => {
		const rows = [{ app: "shop", subject: "/debug", requests: 3 }];
		expect(detectFirstSeen("new_endpoint", rows, W)).toEqual([]);
		expect(detectFirstSeen("new_endpoint", rows, W, 2)).toHaveLength(1);
	});

	it("a higher minimum quiets what the default would raise", () => {
		const rows = Array.from({ length: 30 }, (_, i) => ({ app: "shop", route: "/login", network: `n:${i}`, failures: 5, successes: 0 }));
		expect(detectCredentialStuffing(rows, W)).toHaveLength(1);
		expect(detectCredentialStuffing(rows, W, { ...DEFAULT_THRESHOLDS.credential_stuffing, minNetworks: 40 })).toEqual([]);
	});
});

describe("store and scan", () => {
	it("saves only the overrides, with who and when, and reads them back resolved", async () => {
		const t = resolveThresholds({ new_endpoint: { minRequests: 2 } });
		const saved = await saveMissedThreatThresholds(target, t, "u_1", NOW);
		expect(saved).toEqual({ thresholds: t, updatedAt: NOW.toISOString() });
		expect(mockScan.upserts[0].create).toMatchObject({ databaseConfigId: "db_a", organisationId: "org_a", thresholds: { new_endpoint: { minRequests: 2 } }, thresholdsUpdatedByUserId: "u_1", thresholdsUpdatedAt: NOW });
		mockScan.row!.thresholdsUpdatedAt = NOW;
		expect(await getMissedThreatThresholds("db_a")).toEqual({ thresholds: t, updatedAt: NOW.toISOString() });
	});

	it("an environment that changed nothing reads the defaults", async () => {
		expect(await getMissedThreatThresholds("db_a")).toEqual({ thresholds: DEFAULT_THRESHOLDS, updatedAt: null });
	});

	it("the scan raises with the environment's thresholds", async () => {
		const reader = async (_db: string, build: (t: string) => { sql: string }) => (build("otel_traces").sql.includes("min(Timestamp) >") ? [{ app: "shop", subject: "/debug", requests: 3 }] : []);
		const before = await scanMissedThreats(target, { now: NOW, reader: reader as never, emit: async () => undefined });
		expect(before).toMatchObject({ status: "ok", findings: 0 });
		mockScan.row!.thresholds = { new_endpoint: { minRequests: 2 }, new_destination: { minRequests: 2 } };
		mockScan.row!.lockedUntil = null;
		const after = await scanMissedThreats(target, { now: new Date(NOW.getTime() + 3_600_000), reader: reader as never, emit: async () => undefined });
		expect(after).toMatchObject({ status: "ok" });
		expect((after as { findings: number }).findings).toBeGreaterThan(0);
	});
});
