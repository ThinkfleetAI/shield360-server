// SHIELD: the trace-level view (upstream 9329f5d4d) on the public trace list
// route and the summary route. Both keep their access checks; a body that is
// not JSON is a 400 and never reaches a read.

const mockListRecords = jest.fn();
const mockListSummaries = jest.fn();
const mockFilterConfig = jest.fn();
const mockTraceSummary = jest.fn();
const mockRequireRouteAccess = jest.fn();

jest.mock("@/lib/platform/traces/read", () => ({
	listTraceRecords: (...args: unknown[]) => mockListRecords(...args),
	listTraceSummaries: (...args: unknown[]) => mockListSummaries(...args),
	getTraceFilterConfig: (...args: unknown[]) => mockFilterConfig(...args),
	getTraceSummary: (...args: unknown[]) => mockTraceSummary(...args),
}));
jest.mock("@/lib/platform/logs/read", () => ({ getLogsSummary: jest.fn() }));
jest.mock("@/lib/platform/metrics/read", () => ({ getMetricsSummary: jest.fn() }));
jest.mock("@/lib/access/route-access", () => {
	// The routes wrap their handlers at import, before this file's consts exist.
	const wrapped: unknown[][] = [];
	return {
		__wrapped: wrapped,
		withRouteAccess: (access: unknown, handler: unknown, options: unknown) => {
			wrapped.push([access, options]);
			return handler;
		},
		requireRouteAccess: (...args: unknown[]) => mockRequireRouteAccess(...args),
	};
});
jest.mock("@/constants/shield360-context", () => ({
	getRequestEnvironment: () => "production",
}));

import { POST as tracePost } from "@/app/api/telemetry/trace/route";
import { POST as summaryPost } from "@/app/api/telemetry/summary/[signal]/route";
import { TELEMETRY_SOURCE_INVALID_JSON } from "@/constants/messages/en";
import * as routeAccess from "@/lib/access/route-access";

const wrappedRoutes = (routeAccess as unknown as { __wrapped: unknown[][] }).__wrapped;

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({
		status: init?.status ?? 200,
		json: async () => body,
	}),
};

type Handler = (req: Request, ctx?: unknown) => Promise<{ status: number; json: () => Promise<any> }>;

const timeLimit = {
	start: "2026-09-13T00:00:00.000Z",
	end: "2026-10-13T00:00:00.000Z",
	type: "1M",
};

function request(body: unknown, url: string) {
	return {
		url,
		headers: new Headers(),
		json: async () => {
			if (body instanceof Error) throw body;
			return body;
		},
	} as unknown as Request;
}

beforeEach(() => {
	mockListRecords.mockReset().mockResolvedValue({ err: null, records: [], total: 0 });
	mockListSummaries.mockReset().mockResolvedValue({ err: null, records: [], total: 0 });
	mockFilterConfig.mockReset().mockResolvedValue({ data: [{}] });
	mockTraceSummary.mockReset().mockResolvedValue({ err: null, buckets: [], total: 0, peak: 0 });
	mockRequireRouteAccess.mockReset().mockResolvedValue(null);
});

describe("trace list route", () => {
	const handler = tracePost as unknown as Handler;

	it("is wrapped in the traces read check with a project database config", () => {
		expect(wrappedRoutes).toContainEqual(["traces.read", { requireDbConfig: true }]);
		expect(wrappedRoutes).toContainEqual(["observability.read", { requireDbConfig: true }]);
	});

	it("lists one row per trace for view=traces", async () => {
		const res = await handler(request({ timeLimit }, "http://localhost/api/telemetry/trace?view=traces"));
		expect(res.status).toBe(200);
		expect(mockListSummaries).toHaveBeenCalledTimes(1);
		expect(mockListRecords).not.toHaveBeenCalled();
	});

	it("accepts the view in the body too", async () => {
		await handler(request({ timeLimit, view: "traces" }, "http://localhost/api/telemetry/trace"));
		expect(mockListSummaries).toHaveBeenCalledTimes(1);
	});

	it("keeps the span list by default", async () => {
		await handler(request({ timeLimit }, "http://localhost/api/telemetry/trace"));
		expect(mockListRecords).toHaveBeenCalledTimes(1);
		expect(mockListSummaries).not.toHaveBeenCalled();
	});

	it("refuses a body that is not JSON with a 400", async () => {
		const res = await handler(
			request(new SyntaxError("Unexpected token"), "http://localhost/api/telemetry/trace?view=traces")
		);
		expect(res.status).toBe(400);
		expect((await res.json()).err).toBe(TELEMETRY_SOURCE_INVALID_JSON);
		expect(mockListSummaries).not.toHaveBeenCalled();
	});
});

describe("summary route", () => {
	const handler = summaryPost as unknown as Handler;
	const ctx = { params: { signal: "traces" } };

	it("counts traces for view=traces and spans otherwise", async () => {
		await handler(request({ timeLimit }, "http://localhost/api/telemetry/summary/traces?view=traces"), ctx);
		await handler(request({ timeLimit }, "http://localhost/api/telemetry/summary/traces"), ctx);
		expect(mockTraceSummary.mock.calls[0][1]).toBe("traces");
		expect(mockTraceSummary.mock.calls[0][2]).toBe(true);
		expect(mockTraceSummary.mock.calls[1][2]).toBe(false);
	});

	it("checks the per-signal access before reading", async () => {
		mockRequireRouteAccess.mockResolvedValue({ status: 403, json: async () => ({}) });
		const res = await handler(
			request({ timeLimit }, "http://localhost/api/telemetry/summary/traces?view=traces"),
			ctx
		);
		expect(mockRequireRouteAccess).toHaveBeenCalledWith("traces.read");
		expect(res.status).toBe(403);
		expect(mockTraceSummary).not.toHaveBeenCalled();
	});

	it("refuses a body that is not JSON with a 400", async () => {
		const res = await handler(
			request(new SyntaxError("Unexpected token"), "http://localhost/api/telemetry/summary/traces?view=traces"),
			ctx
		);
		expect(res.status).toBe(400);
		expect(mockTraceSummary).not.toHaveBeenCalled();
	});
});
