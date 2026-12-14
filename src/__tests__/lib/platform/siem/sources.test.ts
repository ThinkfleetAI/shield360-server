/**
 * @jest-environment node
 */
// Reading streams: every ClickHouse read is tenant-scoped, bounded and walks
// a time-ordered key from its cursor; the audit read uses the organisation's
// index, honours project scope and the category split, and leaves rows too
// new to be settled for the next run.
const auditFindMany = jest.fn();
const configFindMany = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		auditEvent: { findMany: (...a: unknown[]) => auditFindMany(...a) },
		databaseConfig: { findMany: (...a: unknown[]) => configFindMany(...a) },
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { intelligenceDataCollector } from "@/lib/platform/common";
import {
	configsInScope,
	gatewayQuery,
	guardQuery,
	networkQuery,
	readAudit,
	readClickHouseStream,
	streamsFor,
	validCursor,
} from "@/lib/platform/siem/sources";

const collector = intelligenceDataCollector as jest.Mock;
const CURSOR = { t: "2026-09-28T10:00:00.000Z", id: "evt-9" };
const SEC = Date.parse(CURSOR.t) / 1000;

beforeEach(() => {
	jest.clearAllMocks();
	auditFindMany.mockResolvedValue([]);
	collector.mockResolvedValue({ data: [] });
});

describe("ClickHouse stream queries", () => {
	it("guard: scoped to the tenant, a week of occurred_at before the cursor, (ingested_at, event_id) after it, bounded", () => {
		const q = guardQuery("cfg_1", CURSOR, 500);
		expect(q).toContain("database_config_id = 'cfg_1'");
		expect(q).toContain(`occurred_at >= toDateTime(${SEC - 7 * 86400})`);
		expect(q).toContain(`(ingested_at, event_id) > (toDateTime(${SEC}), 'evt-9')`);
		expect(q).toContain("ingested_at <= now() - INTERVAL 10 SECOND");
		expect(q).toContain("ORDER BY ingested_at, event_id");
		expect(q).toMatch(/LIMIT 500$/);
		// Nothing a reviewer may not see is selected.
		expect(q).not.toMatch(/\bsubject\b/);
	});

	it("escapes a cursor id rather than trusting it", () => {
		expect(guardQuery("cfg_1", { t: CURSOR.t, id: "x' OR 1=1 --" }, 10)).toContain("'x\\' OR 1=1 --'");
		expect(networkQuery("cfg_1", { t: CURSOR.t, id: "1; DROP" }, 10)).toContain("toUInt64(0)");
		expect(gatewayQuery("cfg_1", { t: CURSOR.t, id: "not-a-uuid" }, 10)).toContain("toUUID('00000000-0000-0000-0000-000000000000')");
	});

	it("network: keyed on arrival and a stable row key, first_seen bounded", () => {
		const q = networkQuery("cfg_1", { t: CURSOR.t, id: "123" }, 200);
		expect(q).toContain("database_config_id = 'cfg_1'");
		expect(q).toContain(`first_seen >= toDateTime(${SEC - 7 * 86400})`);
		expect(q).toContain(`> (toDateTime(${SEC}), toUInt64(123))`);
		expect(q).toMatch(/LIMIT 200$/);
	});

	it("gateway: denials only, (created_at, id) after the cursor", () => {
		const q = gatewayQuery("cfg_1", { t: CURSOR.t, id: "8a6e0804-2bd0-4672-b79d-d97027f9071a" }, 100);
		expect(q).toContain("database_config_id = 'cfg_1'");
		expect(q).toContain("outcome = 'denied'");
		expect(q).toContain(`created_at >= fromUnixTimestamp64Milli(toInt64(${SEC * 1000}))`);
		expect(q).toContain("toUUID('8a6e0804-2bd0-4672-b79d-d97027f9071a')");
		expect(q).not.toMatch(/\bquery\b,|\berror\b,/);
		expect(q).toMatch(/LIMIT 100$/);
	});

	it("refuses to build a query without a valid tenant", () => {
		expect(() => guardQuery("bad tenant'", CURSOR, 10)).toThrow(/tenant/);
	});
});

describe("reading a ClickHouse stream", () => {
	it("maps rows and moves the cursor to the last row's arrival", async () => {
		collector.mockResolvedValue({
			data: [
				{ event_id: "a", occurred_ms: "1759060800000", ingested_s: 1759060805, action: "block" },
				{ event_id: "b", occurred_ms: "1759060801000", ingested_s: 1759060806, action: "warn" },
			],
		});
		const result = await readClickHouseStream({ key: "guard.cfg_1", kind: "guard", databaseConfigId: "cfg_1", projectId: "p1", environment: "production" }, "org_1", CURSOR, 2);
		expect(collector.mock.calls[0][2]).toBe("cfg_1");
		expect(result.events.map((e) => e.kind)).toEqual(["guard.blocked", "guard.warned"]);
		expect(result.events[0]).toMatchObject({ organisationId: "org_1", projectId: "p1", databaseConfigId: "cfg_1" });
		expect(result.next).toEqual({ t: new Date(1759060806 * 1000).toISOString(), id: "b" });
		expect(result.more).toBe(true);
	});

	it("reports no next cursor when there is nothing new", async () => {
		const result = await readClickHouseStream({ key: "network.cfg_1", kind: "network", databaseConfigId: "cfg_1" }, "org_1", CURSOR, 10);
		expect(result).toEqual({ events: [], next: null, more: false });
	});
});

describe("reading the audit log", () => {
	const NOW = new Date("2026-09-28T12:00:00Z");

	it("reads the organization's records after the cursor, oldest first, bounded, and settled", async () => {
		auditFindMany.mockResolvedValue([
			{ id: "c2", organisationId: "org_1", databaseConfigId: null, category: "change", action: "x.create", outcome: "success", actorType: "user", createdAt: new Date("2026-09-28T11:00:00Z") },
		]);
		const result = await readAudit({ organisationId: "org_1", categories: ["audit", "authentication"] }, CURSOR, 500, NOW);
		const args = auditFindMany.mock.calls[0][0];
		expect(args.where.organisationId).toBe("org_1");
		expect(args.where.createdAt).toEqual({ lte: new Date(NOW.getTime() - 5000) });
		expect(args.where.OR).toEqual([{ createdAt: { gt: new Date(CURSOR.t) } }, { createdAt: new Date(CURSOR.t), id: { gt: "evt-9" } }]);
		expect(args.orderBy).toEqual([{ createdAt: "asc" }, { id: "asc" }]);
		expect(args.take).toBe(500);
		expect(args.where).not.toHaveProperty("category");
		expect(result.next).toEqual({ t: "2026-09-28T11:00:00.000Z", id: "c2" });
	});

	it("splits sign-ins from the rest of the audit log by category", async () => {
		await readAudit({ organisationId: "org_1", categories: ["authentication"] }, CURSOR, 10, NOW);
		expect(auditFindMany.mock.calls[0][0].where.category).toBe("auth");
		await readAudit({ organisationId: "org_1", categories: ["audit"] }, CURSOR, 10, NOW);
		expect(auditFindMany.mock.calls[1][0].where.category).toEqual({ not: "auth" });
		expect(await readAudit({ organisationId: "org_1", categories: ["shadow_ai"] }, CURSOR, 10, NOW)).toEqual({ events: [], next: null, more: false });
		expect(auditFindMany).toHaveBeenCalledTimes(2);
	});

	it("keeps a project destination to its own environments' records", async () => {
		await readAudit({ organisationId: "org_1", databaseConfigIds: ["cfg_1", "cfg_2"], categories: ["audit"] }, CURSOR, 10, NOW);
		expect(auditFindMany.mock.calls[0][0].where.databaseConfigId).toEqual({ in: ["cfg_1", "cfg_2"] });
	});
});

describe("streams and scope", () => {
	it("lists one audit stream and one stream per category and config", () => {
		const streams = streamsFor(["audit", "data_protection", "agent_gateway"], [
			{ id: "cfg_1", projectId: "p1", environment: "production" },
			{ id: "bad id'", projectId: "p1", environment: "x" },
		]);
		expect(streams.map((s) => s.key)).toEqual(["audit", "guard.cfg_1", "gateway.cfg_1"]);
	});

	it("covers only the organization's configs, or one project's", async () => {
		configFindMany.mockResolvedValue([]);
		await configsInScope("org_1", null);
		await configsInScope("org_1", "p1");
		expect(configFindMany.mock.calls[0][0].where).toEqual({ project: { organisationId: "org_1" } });
		expect(configFindMany.mock.calls[1][0].where).toEqual({ project: { organisationId: "org_1" }, projectId: "p1" });
	});

	it("falls back to the start date for a missing or malformed cursor", () => {
		const start = new Date("2026-09-01T00:00:00Z");
		expect(validCursor(undefined, start)).toEqual({ t: start.toISOString(), id: "" });
		expect(validCursor({ t: "garbage", id: "x" }, start)).toEqual({ t: start.toISOString(), id: "" });
		expect(validCursor(CURSOR, start)).toEqual(CURSOR);
	});
});
