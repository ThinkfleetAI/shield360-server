import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: hosted fair use — SDK telemetry for an organisation above the hard
 * ceiling of its monthly allowance is answered 429 with Retry-After, before
 * anything is read or written; everyone else's goes through.
 */
jest.mock("@/helpers/server/api-key-binding", () => ({ getAPIKeyInfoForRequest: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdInternal: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));
jest.mock("@/lib/platform/collector/bundled", () => ({ isBundledCollectorDatabase: () => false }));
jest.mock("@/lib/platform/collector/otlp-proxy", () => ({
	OTLP_SIGNALS: new Set(["traces", "metrics", "logs"]),
	forwardRetainedToCollector: jest.fn(),
	readOtlpBody: jest.fn(async () => ({ body: new ArrayBuffer(0) })),
}));
jest.mock("@/lib/platform/otlp/write", () => ({
	ingestOtlp: jest.fn(async () => ({ ok: true })),
	otlpResponse: jest.fn(() => Response.json({}, { status: 200 })),
}));
const mockCheck = jest.fn();
jest.mock("@/lib/billing/fair-use", () => ({
	...jest.requireActual("@/lib/billing/fair-use"),
	checkTelemetryIngest: (...a: unknown[]) => mockCheck(...a),
}));

import { POST } from "@/app/api/ingest/otlp/v1/[signal]/route";
import { getAPIKeyInfoForRequest } from "@/helpers/server/api-key-binding";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import { readOtlpBody } from "@/lib/platform/collector/otlp-proxy";
import { ingestOtlp } from "@/lib/platform/otlp/write";

const request = () => ({ headers: { get: (k: string) => (k.toLowerCase() === "authorization" ? "Bearer s360-test-key" : null) } }) as unknown as Request;
const traces = { params: { signal: "traces" } };
const database = { id: "db-acme", projectId: "proj-acme", host: "clickhouse", port: "8123", database: "shield360_t_acme" };

beforeEach(() => {
	jest.clearAllMocks();
	(getAPIKeyInfoForRequest as jest.Mock).mockResolvedValue([null, { id: "key-1", databaseConfigId: "db-acme" }]);
	(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(database);
});

it("answers 429 with Retry-After above the ceiling, and writes nothing", async () => {
	mockCheck.mockResolvedValue({ allowance: "telemetry_spans", allowed: 100, used: 200, retryAfterSeconds: 3600 });
	const response = await POST(request(), routeContext(traces));
	expect(response.status).toBe(429);
	expect(response.headers.get("Retry-After")).toBe("3600");
	expect((await response.json()).limit).toBe("telemetry_spans");
	expect(mockCheck).toHaveBeenCalledWith(database);
	expect(readOtlpBody).not.toHaveBeenCalled();
	expect(ingestOtlp).not.toHaveBeenCalled();
});

it("accepts telemetry within the allowance", async () => {
	mockCheck.mockResolvedValue(null);
	const response = await POST(request(), routeContext(traces));
	expect(response.status).toBe(200);
	expect(ingestOtlp).toHaveBeenCalled();
});

it("is never refused outside the hosted SaaS", async () => {
	const { checkTelemetryIngest } = jest.requireActual("@/lib/billing/fair-use");
	const previous = process.env.SHIELD360_EDITION;
	process.env.SHIELD360_EDITION = "enterprise";
	try {
		expect(await checkTelemetryIngest(database)).toBeNull();
	} finally {
		process.env.SHIELD360_EDITION = previous;
	}
});
