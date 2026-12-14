/**
 * @jest-environment node
 */
const mockKeys: Record<string, any> = {};
const mockFlagged: Record<string, any>[] = [];
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		edgeContextKey: {
			findUnique: jest.fn(async ({ where }: any) => mockKeys[where.databaseConfigId] ?? null),
			upsert: jest.fn(async ({ where, create, update }: any) => {
				mockKeys[where.databaseConfigId] = mockKeys[where.databaseConfigId] ? { ...mockKeys[where.databaseConfigId], ...update } : { ...create };
				return mockKeys[where.databaseConfigId];
			}),
		},
		edgeFlaggedClient: {
			deleteMany: jest.fn(async () => ({ count: 0 })),
			upsert: jest.fn(async ({ where, create, update }: any) => {
				const k = where.databaseConfigId_address;
				let row = mockFlagged.find((r) => r.databaseConfigId === k.databaseConfigId && r.address === k.address);
				if (row) Object.assign(row, { ...update, hits: row.hits + 1 });
				else mockFlagged.push((row = { id: `f${mockFlagged.length}`, hits: 1, block: false, ...create }));
				return row;
			}),
			update: jest.fn(async () => ({})),
			findMany: jest.fn(async () => mockFlagged.map((r) => ({ address: r.address, expiresAt: r.expiresAt, block: r.block }))),
		},
	},
}));

import { contextKeysFor, edgeContextSection, rotateContextKey } from "@/lib/platform/edge/context-keys";
import { listFlaggedClients, parseFlaggedReport, recordFlaggedClients } from "@/lib/platform/edge/flagged-clients";
import { buildTriangleQuery, triangleCaught } from "@/lib/platform/edge/triangle-view";
import { triangleCoverage } from "@/lib/security/rules/triangle";

// SHIELD: the protection triangle — keys, app-verdict blocks shared between instances, coverage and correlation.

beforeAll(() => {
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = process.env.SHIELD360_VAULT_ENCRYPTION_KEY || "k".repeat(64);
});

describe("context keys", () => {
	it("are created once, stored encrypted, and rotation keeps the previous key verifying", async () => {
		const first = await contextKeysFor("db1");
		expect(first).toHaveLength(1);
		expect(first[0].kid).toMatch(/^[0-9a-f]{8}$/);
		expect(first[0].key).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(mockKeys.db1.secret).not.toBe(first[0].key);
		expect(await contextKeysFor("db1")).toEqual(first);
		await rotateContextKey("db1");
		const after = await contextKeysFor("db1");
		expect(after).toHaveLength(2);
		expect(after[1]).toEqual(first[0]);
		expect(await edgeContextSection("db1")).toEqual({ keys: after });
	});
});

describe("app-verdict blocks between instances", () => {
	it("carry block, and a later mark never lifts it", async () => {
		expect(parseFlaggedReport({ clients: [{ address: "198.51.100.7", ttlSeconds: 600, block: true }] })).toEqual([{ address: "198.51.100.7", ttlSeconds: 600, block: true }]);
		expect(parseFlaggedReport({ clients: [{ address: "198.51.100.7", ttlSeconds: 600, block: "yes" }] })).toBeNull();
		await recordFlaggedClients("db1", [{ address: "198.51.100.7", ttlSeconds: 600, block: true }]);
		await recordFlaggedClients("db1", [{ address: "198.51.100.7", ttlSeconds: 600 }]);
		expect(mockFlagged[0].block).toBe(true);
		const list = await listFlaggedClients("db1", new Date(0));
		expect(list[0]).toMatchObject({ address: "198.51.100.7", block: true });
	});
});

describe("coverage and correlation", () => {
	const on = { layer: "edge" as const, status: "enforced" as const, notes: [], outputs: [] };
	const off = { layer: "sdk_guard" as const, status: "not_enforced" as const, notes: [], outputs: [] };
	it("says which layers enforce a rule and what a missing one adds", () => {
		expect(triangleCoverage({ edge: on, rasp: [], sdkGuard: off })).toEqual({ enforcing: ["edge"], reporting: [], addable: ["app", "sdk_guard"], appsInstalled: false });
		expect(triangleCoverage({ edge: on, rasp: [{ ...on, layer: "rasp" }], sdkGuard: { ...off, status: "not_applicable" } })).toEqual({ enforcing: ["edge", "app"], reporting: [], addable: [], appsInstalled: true });
	});
	it("counts caught at Edge, in the app, and by both", () => {
		const q = buildTriangleQuery("t", { start: new Date(0), end: new Date(1000) });
		expect(q.sql).toContain("triangle.verdict");
		expect(q.params.edgeRules).toContain("waf.blocked");
		expect(triangleCaught({ edge: "10", app: "3", both: "4" })).toEqual({ edgeOnly: 6, appOnly: 3, both: 4 });
		expect(triangleCaught(undefined)).toBeNull();
	});
});
