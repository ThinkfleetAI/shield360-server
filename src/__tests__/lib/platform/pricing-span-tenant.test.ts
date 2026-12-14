/**
 * @jest-environment node
 *
 * SHIELD: security — recalculating one span's cost stays in the caller's own
 * tenant. It used to read the first pricing config of the whole platform and
 * price the span from, and write the cost to, that config's database, which on
 * a multi-tenant deployment is another organisation's.
 */
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "user_a", email: "a@example.com" })) }));
jest.mock("@/lib/platform/common", () => ({
	OTEL_TRACES_TABLE_NAME: "otel_traces",
	dataCollector: jest.fn(async () => ({ data: [], err: null })),
}));
jest.mock("@/lib/platform/traces/read", () => ({
	getTraceSpanRecord: jest.fn(async () => ({
		// Every attribute reads "100": provider and model "100", 100 tokens each.
		record: { SpanId: "span_1", Timestamp: "2026-11-19 00:00:00", SpanAttributes: new Proxy({}, { get: () => "100" }) },
		err: null,
	})),
}));
jest.mock("@/lib/platform/providers/provider-registry", () => ({
	ProviderRegistry: { getModel: jest.fn(async () => ({ inputPricePerMToken: 1, outputPricePerMToken: 2 })) },
}));
jest.mock("@/lib/telemetry-source", () => ({ resolveTelemetrySourceDescriptor: jest.fn() }));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdInternal: jest.fn(),
	getDBConfigByUser: jest.fn(async () => ({ id: "cfg_own" })),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { pricingConfigs: { findFirst: jest.fn(async () => ({ id: "pc_other", databaseConfigId: "cfg_other_tenant" })) } },
}));

import { setPricingForSpanId } from "@/lib/platform/pricing";
import { dataCollector } from "@/lib/platform/common";
import { ProviderRegistry } from "@/lib/platform/providers/provider-registry";
import { resolveTelemetrySourceDescriptor } from "@/lib/telemetry-source";
import prisma from "@/lib/prisma";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;

beforeEach(() => jest.clearAllMocks());

it("prices and writes the span in the caller's own database config, never another tenant's", async () => {
	mocked(resolveTelemetrySourceDescriptor).mockResolvedValue({ id: "builtin", type: "clickhouse", isBuiltIn: true });
	const result = await setPricingForSpanId("span_1");
	expect(result.success).toBe(true);
	expect(mocked(ProviderRegistry.getModel)).toHaveBeenCalledWith("100", "100", "cfg_own");
	const writes = mocked(dataCollector).mock.calls.filter((call) => call[1] === "exec");
	expect(writes).toHaveLength(1);
	expect(writes[0][2]).toBe("cfg_own");
	expect(mocked(prisma.pricingConfigs.findFirst)).not.toHaveBeenCalled();
});

it("uses the database config the span was read from when the source names one", async () => {
	mocked(resolveTelemetrySourceDescriptor).mockResolvedValue({ id: "builtin:cfg_env", type: "clickhouse", isBuiltIn: true, dbConfigId: "cfg_env" });
	await setPricingForSpanId("span_1", { environment: "staging" });
	const writes = mocked(dataCollector).mock.calls.filter((call) => call[1] === "exec");
	expect(writes[0][2]).toBe("cfg_env");
	expect(writes.map((call) => call[2])).not.toContain("cfg_other_tenant");
});
