/**
 * @jest-environment node
 */
const mockRows: Record<string, any>[] = [];
const mockUpdated: string[] = [];
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		edgeUsageHour: {
			findMany: jest.fn(async ({ where }: any) => mockRows.filter((r) => r.reportedAt === null && r.hour < where.hour.lt && r.hour >= where.hour.gte)),
			updateMany: jest.fn(async ({ where, data }: any) => {
				for (const r of mockRows) if (where.id.in.includes(r.id)) Object.assign(r, data);
				mockUpdated.push(...where.id.in);
				return { count: where.id.in.length };
			}),
			upsert: jest.fn(async () => ({})),
		},
	},
}));
jest.mock("@/lib/audit/record", () => ({ organisationOfConfig: jest.fn(async (id: string) => (id === "db_gone" ? undefined : `org_${id}`)) }));

import prisma from "@/lib/prisma";
import { hourOf, parseEdgeMetering, recordEdgeMeteringBeat, reportEdgeMarketplaceUsage, summarizeEdgeUsage, EDGE_USAGE_EVENTS, MAX_BEAT_BYTES } from "@/lib/platform/edge/marketplace-metering";

// SHIELD: marketplace metering — parsing, hourly sums, idempotent reports, and nothing for BYOL or self-hosted.

const H = (iso: string) => new Date(iso);

describe("the heartbeat's metering section", () => {
	it("is parsed strictly and bounded", () => {
		expect(parseEdgeMetering({ cloud: "aws", billing: "marketplace", bytesSinceLast: 10 })).toEqual({ cloud: "aws", billing: "marketplace", bytesSinceLast: 10 });
		expect(parseEdgeMetering({ cloud: "oracle", billing: "marketplace" })).toBeNull();
		expect(parseEdgeMetering({ cloud: "aws", billing: "free" })).toBeNull();
		expect(parseEdgeMetering({ cloud: "aws", billing: "marketplace", bytesSinceLast: -1 })).toBeNull();
		expect(parseEdgeMetering({ cloud: "aws", billing: "marketplace", bytesSinceLast: Number.MAX_SAFE_INTEGER })!.bytesSinceLast).toBe(MAX_BEAT_BYTES);
	});
});

describe("recording beats", () => {
	const env = process.env.SHIELD360_EDITION;
	afterEach(() => {
		process.env.SHIELD360_EDITION = env;
		jest.clearAllMocks();
	});
	it("records marketplace installs in the hosted edition only, never BYOL", async () => {
		process.env.SHIELD360_EDITION = "cloud";
		await recordEdgeMeteringBeat({ databaseConfigId: "db1", instanceId: "i1" }, { cloud: "aws", billing: "byol", bytesSinceLast: 5 });
		expect(prisma.edgeUsageHour.upsert).not.toHaveBeenCalled();
		await recordEdgeMeteringBeat({ databaseConfigId: "db1", instanceId: "i1" }, { cloud: "aws", billing: "marketplace", bytesSinceLast: 5 }, H("2026-11-20T10:42:00Z"));
		expect(prisma.edgeUsageHour.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { instanceId_hour: { instanceId: "i1", hour: H("2026-11-20T10:00:00Z") } } }));
		process.env.SHIELD360_EDITION = "enterprise";
		await recordEdgeMeteringBeat({ databaseConfigId: "db1", instanceId: "i1" }, { cloud: "aws", billing: "marketplace", bytesSinceLast: 5 });
		expect(prisma.edgeUsageHour.upsert).toHaveBeenCalledTimes(1);
	});
});

describe("hourly reports", () => {
	it("sum instance-hours and GB per organization and hour", () => {
		const orgs = new Map([["db1", "org1"], ["db2", "org1"], ["db3", "org3"]]);
		const out = summarizeEdgeUsage(
			[
				{ databaseConfigId: "db1", hour: H("2026-11-20T09:00:00Z"), bytes: BigInt(1500000000) },
				{ databaseConfigId: "db2", hour: H("2026-11-20T09:00:00Z"), bytes: BigInt(500000000) },
				{ databaseConfigId: "db3", hour: H("2026-11-20T09:00:00Z"), bytes: BigInt(0) },
				{ databaseConfigId: "db_unknown", hour: H("2026-11-20T09:00:00Z"), bytes: BigInt(1) },
			],
			orgs
		);
		expect(out).toEqual([
			{ organisationId: "org1", hour: H("2026-11-20T09:00:00Z"), instanceHours: 2, gb: 2 },
			{ organisationId: "org3", hour: H("2026-11-20T09:00:00Z"), instanceHours: 1, gb: 0 },
		]);
		expect(hourOf(H("2026-11-20T09:59:59Z"))).toEqual(H("2026-11-20T09:00:00Z"));
	});

	it("send closed hours once, with idempotency keys, and skip the open hour", async () => {
		mockRows.push(
			{ id: "r1", databaseConfigId: "db1", hour: H("2026-11-20T08:00:00Z"), bytes: BigInt(2000000000), reportedAt: null },
			{ id: "r2", databaseConfigId: "db1", hour: H("2026-11-20T10:00:00Z"), bytes: BigInt(1), reportedAt: null }
		);
		const record = jest.fn(async () => ({ id: "e", duplicate: false }));
		const now = H("2026-11-20T10:05:00Z");
		const first = await reportEdgeMarketplaceUsage({ now, enabled: () => true, record });
		expect(first).toEqual({ hours: 1, events: 2, failed: 0 });
		expect(record).toHaveBeenCalledWith(expect.objectContaining({ event: EDGE_USAGE_EVENTS.instanceHours, idempotencyKey: "edge-hours:org_db1:2026-11-20T08:00:00.000Z", externalId: "org_db1", payload: { value: 1, hour: "2026-11-20T08:00:00.000Z" } }));
		expect(record).toHaveBeenCalledWith(expect.objectContaining({ event: EDGE_USAGE_EVENTS.gbProxied, payload: { value: 2, hour: "2026-11-20T08:00:00.000Z" } }));
		expect(mockUpdated).toEqual(["r1"]);
		const again = await reportEdgeMarketplaceUsage({ now, enabled: () => true, record });
		expect(again).toEqual({ hours: 0, events: 0, failed: 0 });
		expect(await reportEdgeMarketplaceUsage({ now, enabled: () => false, record })).toEqual({ hours: 0, events: 0, failed: 0 });
	});
});
