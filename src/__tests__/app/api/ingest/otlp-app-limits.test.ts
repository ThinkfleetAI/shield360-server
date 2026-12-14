import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: app limits (SaaS) — the SDK ingest route asks the app gate about
 * every trace export, on both ways on (written by the platform, or passed to
 * the bundled collector): an export whose every span was a refused app's AI
 * span is answered 402 app_limit_reached with the apps and the limit; a mixed
 * export is written without them and the exporter is told in OTLP's partial
 * success; logs and metrics are never gated.
 */
jest.mock("@/helpers/server/api-key-binding", () => ({ getAPIKeyInfoForRequest: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdInternal: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));
const mockBundled = jest.fn(() => false);
jest.mock("@/lib/platform/collector/bundled", () => ({ isBundledCollectorDatabase: () => mockBundled() }));
const mockForward = jest.fn();
jest.mock("@/lib/platform/collector/otlp-proxy", () => ({
	OTLP_SIGNALS: new Set(["traces", "metrics", "logs"]),
	forwardRetainedToCollector: (...a: unknown[]) => mockForward(...a),
	readOtlpBody: jest.fn(async () => ({ body: new ArrayBuffer(0) })),
}));
const mockIngest = jest.fn();
jest.mock("@/lib/platform/otlp/write", () => ({
	...jest.requireActual("@/lib/platform/otlp/write"),
	ingestOtlp: (...a: unknown[]) => mockIngest(...a),
}));
jest.mock("@/lib/billing/fair-use", () => ({ ...jest.requireActual("@/lib/billing/fair-use"), checkTelemetryIngest: async () => null }));
const mockGateFor = jest.fn();
jest.mock("@/lib/billing/app-limits", () => ({ ...jest.requireActual("@/lib/billing/app-limits"), appTraceGate: (...a: unknown[]) => mockGateFor(...a) }));
// SHIELD: free app protection — the free tool's cap on stored WAF events.
const mockWafGate = jest.fn();
jest.mock("@/lib/billing/app-protection", () => ({ protectionEventGate: (...a: unknown[]) => mockWafGate(...a) }));

import { POST } from "@/app/api/ingest/otlp/v1/[signal]/route";
import { getAPIKeyInfoForRequest } from "@/helpers/server/api-key-binding";
import { getDBConfigByIdInternal } from "@/lib/db-config";
import type { AppGateResult } from "@/lib/billing/app-limits";

const request = (contentType = "application/json") =>
	({
		headers: {
			get: (k: string) => (k.toLowerCase() === "authorization" ? "Bearer s360-test-key" : k.toLowerCase() === "content-type" ? contentType : null),
		},
	}) as unknown as Request;
const ctx = (signal: string) => ({ params: { signal } });
const database = { id: "db-acme", projectId: "proj-acme", environment: "production", host: "clickhouse", port: "8123", database: "shield360_t_acme" };
const result = (over: Partial<AppGateResult>): AppGateResult => ({ refusedApps: [], dropped: 0, kept: 0, limit: 1, used: 1, ...over });

/** An OTLP/JSON answer (the test Response keeps the body as it was given). */
const otlpBody = async (response: Response) => JSON.parse(await response.text());

/** ingestOtlp as the platform runs it: the narrow step sees the decoded export before anything is written. */
const ingestThatNarrows = () =>
	mockIngest.mockImplementation(async ({ narrow }: { narrow?: (r: Record<string, unknown>) => Promise<void> }) => {
		await narrow?.({ resourceSpans: [] });
		return { ok: true, format: "json", accepted: 1, rejected: 0, byTable: {} };
	});

beforeEach(() => {
	jest.clearAllMocks();
	mockWafGate.mockResolvedValue(null);
	mockBundled.mockReturnValue(false);
	(getAPIKeyInfoForRequest as jest.Mock).mockResolvedValue([null, { id: "key-1", databaseConfigId: "db-acme" }]);
	(getDBConfigByIdInternal as jest.Mock).mockResolvedValue(database);
	ingestThatNarrows();
});

it("answers 402 app_limit_reached, writing nothing, when every span was a refused app's", async () => {
	mockGateFor.mockResolvedValue(async () => result({ refusedApps: ["search"], dropped: 3, kept: 0 }));
	const response = await POST(request(), routeContext(ctx("traces")));
	expect(response.status).toBe(402);
	const body = await response.json();
	expect(body).toEqual(
		expect.objectContaining({ code: "app_limit_reached", limit: "production_apps", allowed: 1, used: 1, apps: ["search"], refusedSpans: 3, upgrade: true })
	);
	expect(body.err).toContain("search");
	expect(mockGateFor).toHaveBeenCalledWith(database);
});

it("writes what is left of a mixed export and reports the refused spans as a partial success", async () => {
	mockGateFor.mockResolvedValue(async () => result({ refusedApps: ["search"], dropped: 2, kept: 5 }));
	const response = await POST(request(), routeContext(ctx("traces")));
	expect(response.status).toBe(200);
	const body = await otlpBody(response);
	expect(body.partialSuccess.rejectedSpans).toBe(2);
	expect(body.partialSuccess.errorMessage).toMatch(/^app_limit_reached: 2 AI span\(s\) from search were refused/);
});

it("answers as before when nothing was refused", async () => {
	mockGateFor.mockResolvedValue(async () => result({}));
	const response = await POST(request(), routeContext(ctx("traces")));
	expect(response.status).toBe(200);
	expect(await otlpBody(response)).toEqual({});
});

it("takes an SDK's collector marker off before the gate sees the export", async () => {
	let seen: unknown;
	mockGateFor.mockResolvedValue(async (decoded: Record<string, unknown>) => {
		seen = JSON.parse(JSON.stringify(decoded));
		return result({});
	});
	const marked = {
		resourceSpans: [{ resource: { attributes: [{ key: "shield360.collector.id", value: { stringValue: "spoofed" } }, { key: "service.name", value: { stringValue: "search" } }] } }],
	};
	mockIngest.mockImplementation(async ({ narrow }: { narrow: (r: Record<string, unknown>) => Promise<void> }) => {
		await narrow(marked);
		return { ok: true, format: "json", accepted: 1, rejected: 0, byTable: {} };
	});
	await POST(request(), routeContext(ctx("traces")));
	expect(seen).toEqual({ resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: "search" } }] } }] });
});

it("does not gate logs or metrics, or where there is no limit", async () => {
	mockGateFor.mockResolvedValue(null);
	const response = await POST(request(), routeContext(ctx("traces")));
	// narrow still strips collector markers; with no gate it refuses nothing.
	await expect(mockIngest.mock.calls[0][0].narrow({ resourceSpans: [] })).resolves.toBeUndefined();
	expect(response.status).toBe(200);
	mockGateFor.mockClear();
	await POST(request(), routeContext(ctx("logs")));
	await POST(request(), routeContext(ctx("metrics")));
	expect(mockGateFor).not.toHaveBeenCalled();
});

describe("the bundled collector's database", () => {
	beforeEach(() => mockBundled.mockReturnValue(true));

	it("refuses a wholly refused export before forwarding", async () => {
		mockGateFor.mockResolvedValue(async () => result({ refusedApps: ["search"], dropped: 1, kept: 0 }));
		mockForward.mockImplementation(async (_r: unknown, _s: unknown, _id: unknown, _m: unknown, prepare: (r: Record<string, unknown>) => Promise<void>) => {
			await prepare({ resourceSpans: [] });
			return new Response("{}", { status: 200 });
		});
		const response = await POST(request(), routeContext(ctx("traces")));
		expect(response.status).toBe(402);
		expect((await response.json()).code).toBe("app_limit_reached");
	});

	it("tells the sender what was refused from a mixed export the collector accepted", async () => {
		mockGateFor.mockResolvedValue(async () => result({ refusedApps: ["search"], dropped: 1, kept: 4 }));
		mockForward.mockImplementation(async (_r: unknown, _s: unknown, _id: unknown, _m: unknown, prepare: (r: Record<string, unknown>) => Promise<void>) => {
			await prepare({ resourceSpans: [] });
			return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
		});
		const response = await POST(request(), routeContext(ctx("traces")));
		expect(response.status).toBe(200);
		expect((await otlpBody(response)).partialSuccess.rejectedSpans).toBe(1);
	});
});

// SHIELD: free app protection — past the free tool's cap, Edge's WAF events are
// taken out of the spans before they are written; the spans stay and the
// exporter is answered as usual. Logs and metrics are never asked.
it("takes WAF events past the free tool's cap out of the spans, keeping the spans, and answers 200", async () => {
	mockGateFor.mockResolvedValue(null);
	mockWafGate.mockResolvedValue(async (n: number) => Math.min(n, 1));
	const exported = {
		resourceSpans: [{ scopeSpans: [{ spans: [{ name: "GET /a", events: [{ name: "shield360.edge.event" }] }, { name: "GET /b", events: [{ name: "shield360.edge.event" }] }] }] }],
	};
	mockIngest.mockImplementation(async ({ narrow }: { narrow?: (r: Record<string, unknown>) => Promise<void> }) => {
		await narrow?.(exported);
		return { ok: true, format: "json", accepted: 2, rejected: 0, byTable: {} };
	});
	const response = await POST(request(), routeContext(ctx("traces")));
	expect(response.status).toBe(200);
	expect(mockWafGate).toHaveBeenCalledWith("db-acme");
	const spans = exported.resourceSpans[0].scopeSpans[0].spans;
	expect(spans.map((span) => span.events.length)).toEqual([1, 0]);

	mockWafGate.mockClear();
	await POST(request(), routeContext(ctx("logs")));
	expect(mockWafGate).not.toHaveBeenCalled();
});

