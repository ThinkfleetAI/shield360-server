/**
 * @jest-environment node
 *
 * SHIELD: fast delivery to Edge — the access version changes with a block,
 * its undo and its expiry; one server reads the stores at most once per
 * window per environment; a failed read is never cached.
 */

type Row = { databaseConfigId: string; target: string; outcome: string; targetKind: string; expiresAt: Date };

const rows: Row[] = [];
const mockFindMany = jest.fn(async ({ where }: { where: { databaseConfigId: string; outcome: { in: string[] }; expiresAt: { gt: Date } } }) =>
	rows.filter((r) => r.databaseConfigId === where.databaseConfigId && where.outcome.in.includes(r.outcome) && r.expiresAt > where.expiresAt.gt)
);
const mockEdgeSettings = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { responseAction: { findMany: (a: never) => mockFindMany(a) }, edgeSettings: { findUnique: (a: unknown) => mockEdgeSettings(a) }, securityRuleSetVersion: { findFirst: async () => null } },
}));

import { edgeAccessVersion, edgeDecisionsVersion } from "@/lib/platform/response-rules/delivery";
import { cachedVersion, DELIVERY_CACHE_MS, invalidateDelivery, resetDeliveryCache } from "@/lib/platform/response-rules/delivery-cache";

const NOW = new Date("2026-11-17T12:00:00Z");

beforeEach(() => {
	jest.clearAllMocks();
	rows.length = 0;
	resetDeliveryCache();
	jest.useFakeTimers({ now: NOW, doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
	mockEdgeSettings.mockResolvedValue(null);
});

afterEach(() => jest.useRealTimers());

const block = (target: string, minutes: number, databaseConfigId = "db1", outcome = "blocked") =>
	rows.push({ databaseConfigId, target, outcome, targetKind: "client_ip", expiresAt: new Date(Date.now() + minutes * 60_000) });

describe("edgeAccessVersion", () => {
	it("is the same for the same lists in any order and differs when one changes", () => {
		const a = edgeAccessVersion({ access: { allow: ["10.0.0.0/8"], deny: ["203.0.113.7", "198.51.100.1"] } });
		expect(a).toMatch(/^[0-9a-f]{32}$/);
		expect(edgeAccessVersion({ access: { deny: ["198.51.100.1", "203.0.113.7"], allow: ["10.0.0.0/8"] } })).toBe(a);
		expect(edgeAccessVersion({ access: { allow: ["10.0.0.0/8"], deny: ["203.0.113.7"] } })).not.toBe(a);
		expect(edgeAccessVersion({ access: { allow: ["10.0.0.0/8"], deny: ["203.0.113.7", "198.51.100.1"], challenge: ["192.0.2.4"] } })).not.toBe(a);
		// Nothing served and empty lists are the same state.
		expect(edgeAccessVersion(undefined)).toBe(edgeAccessVersion({ access: { allow: [], deny: [] } }));
	});
});

describe("edgeDecisionsVersion", () => {
	it("changes on a block, on its undo and on its expiry", async () => {
		const empty = await edgeDecisionsVersion("db1");
		block("203.0.113.7", 10);
		invalidateDelivery("db1"); // the engine on this server
		const blocked = await edgeDecisionsVersion("db1");
		expect(blocked).not.toBe(empty);

		rows[0].outcome = "undone";
		invalidateDelivery("db1"); // actOn on this server
		expect(await edgeDecisionsVersion("db1")).toBe(empty);

		// Expiry writes nothing: the version changes once the cache window passes.
		rows[0].outcome = "blocked";
		jest.advanceTimersByTime(DELIVERY_CACHE_MS);
		expect(await edgeDecisionsVersion("db1")).toBe(blocked);
		jest.advanceTimersByTime(10 * 60_000);
		expect(await edgeDecisionsVersion("db1")).toBe(empty);
	});

	it("sees a change made on another server within the cache window", async () => {
		const before = await edgeDecisionsVersion("db1");
		block("203.0.113.7", 10); // no invalidate: another server wrote it
		expect(await edgeDecisionsVersion("db1")).toBe(before);
		jest.advanceTimersByTime(DELIVERY_CACHE_MS);
		expect(await edgeDecisionsVersion("db1")).not.toBe(before);
	});

	it("is scoped to the environment", async () => {
		const other = await edgeDecisionsVersion("db2");
		block("203.0.113.7", 10, "db1");
		expect(await edgeDecisionsVersion("db2")).toBe(other);
		expect(mockFindMany.mock.calls.every(([a]) => ["db1", "db2"].includes((a as { where: { databaseConfigId: string } }).where.databaseConfigId))).toBe(true);
		expect(await edgeDecisionsVersion("db1")).not.toBe(other);
	});

	it("includes blocks people add to the Edge deny list", async () => {
		const before = await edgeDecisionsVersion("db1");
		mockEdgeSettings.mockResolvedValue({ waf: { access: { allow: [], deny: ["203.0.113.9"] } } });
		invalidateDelivery("db1");
		expect(await edgeDecisionsVersion("db1")).not.toBe(before);
	});

	it("reads the stores once per window however many instances ask", async () => {
		await Promise.all(Array.from({ length: 20 }, () => edgeDecisionsVersion("db1")));
		await edgeDecisionsVersion("db1");
		expect(mockFindMany).toHaveBeenCalledTimes(1);
		jest.advanceTimersByTime(DELIVERY_CACHE_MS);
		await edgeDecisionsVersion("db1");
		expect(mockFindMany).toHaveBeenCalledTimes(2);
	});

	it("never caches a failed read", async () => {
		mockFindMany.mockRejectedValueOnce(new Error("db down"));
		await expect(edgeDecisionsVersion("db1")).rejects.toThrow("db down");
		await expect(edgeDecisionsVersion("db1")).resolves.toMatch(/^[0-9a-f]{32}$/);
	});
});

describe("cachedVersion", () => {
	it("does not let a read that started before a change refill the cache", async () => {
		let release!: (v: string) => void;
		const slow = cachedVersion("db1", () => new Promise<string>((r) => (release = r)));
		invalidateDelivery("db1");
		release("old");
		expect(await slow).toBe("old");
		expect(await cachedVersion("db1", async () => "new")).toBe("new");
	});
});
