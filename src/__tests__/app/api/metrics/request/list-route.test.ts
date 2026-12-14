// SHIELD: the trace and exception list routes take a page cursor; a forged
// one, or a body that is not JSON, is a 400 and never reaches the query.

const mockList = jest.fn();
const mockListSummaries = jest.fn();

jest.mock("@/lib/platform/traces/read", () => ({
	listTraceRecords: (...args: unknown[]) => mockList(...args),
	listTraceSummaries: (...args: unknown[]) => mockListSummaries(...args),
}));
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (_access: unknown, handler: unknown) => handler,
}));
jest.mock("@/constants/shield360-context", () => ({
	getRequestEnvironment: () => "production",
}));

import { POST as tracesPost } from "@/app/api/metrics/request/route";
import { POST as exceptionsPost } from "@/app/api/telemetry/exception/route";
import { TELEMETRY_LIST_INVALID_CURSOR } from "@/constants/messages/en";

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({
		status: init?.status ?? 200,
		json: async () => body,
	}),
};

const timeLimit = {
	start: "2026-09-13T00:00:00.000Z",
	end: "2026-10-13T00:00:00.000Z",
	type: "1M",
};

function request(body: unknown, url = "http://localhost/api/telemetry/request") {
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
	mockList.mockReset();
	mockList.mockResolvedValue({ err: null, records: [], total: 0, nextCursor: null });
	mockListSummaries.mockReset();
	mockListSummaries.mockResolvedValue({ err: null, records: [], total: 0 });
});

describe.each([
	["traces", tracesPost],
	["exceptions", exceptionsPost],
])("%s list route", (_name, post) => {
	const handler = post as unknown as (req: Request) => Promise<{ status: number; json: () => Promise<any> }>;

	it("passes a valid cursor through to the read", async () => {
		const cursor = { ts: "2026-10-12 23:59:59.123456789", spanId: "a1b2c3d4" };
		const res = await handler(request({ timeLimit, limit: 25, offset: 25, cursor }));
		expect(res.status).toBe(200);
		expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ cursor, offset: 25, limit: 25 }));
	});

	// SHIELD: a list the browser gives up on is cancelled on ClickHouse too.
	it("hands the request's abort signal to the read", async () => {
		const signal = new AbortController().signal;
		const res = await handler({ ...request({ timeLimit, limit: 25 }), signal } as unknown as Request);
		expect(res.status).toBe(200);
		expect(mockList).toHaveBeenCalledWith(expect.objectContaining({ signal }));
	});

	it("refuses a forged cursor with a 400", async () => {
		const res = await handler(
			request({ timeLimit, limit: 25, cursor: { ts: "2026-10-12 00:00:00' OR 1=1 --", spanId: "a" } })
		);
		expect(res.status).toBe(400);
		expect((await res.json()).err).toBe(TELEMETRY_LIST_INVALID_CURSOR);
		expect(mockList).not.toHaveBeenCalled();
	});

	it("refuses a body that is not JSON with a 400", async () => {
		const res = await handler(request(new SyntaxError("Unexpected token")));
		expect(res.status).toBe(400);
		expect(mockList).not.toHaveBeenCalled();
	});
});

describe("traces list route, trace-level view", () => {
	const handler = tracesPost as unknown as (req: Request) => Promise<{ status: number; json: () => Promise<any> }>;
	const traceViewUrl = "http://localhost/api/telemetry/request?view=traces";

	it("lists one row per trace for view=traces", async () => {
		const res = await handler(request({ timeLimit, limit: 25, offset: 50 }, traceViewUrl));
		expect(res.status).toBe(200);
		expect(mockListSummaries).toHaveBeenCalledWith(expect.objectContaining({ limit: 25, offset: 50 }));
		expect(mockList).not.toHaveBeenCalled();
	});

	it("pages traces by offset and never forwards a cursor", async () => {
		const res = await handler(
			request({ timeLimit, limit: 25, cursor: { ts: "2026-10-12 00:00:00' OR 1=1 --", spanId: "a" } }, traceViewUrl)
		);
		expect(res.status).toBe(200);
		expect(mockListSummaries.mock.calls[0][0]).not.toHaveProperty("cursor");
	});

	it("keeps the span list for any other view value", async () => {
		await handler(request({ timeLimit }, "http://localhost/api/telemetry/request?view=spans"));
		expect(mockList).toHaveBeenCalledTimes(1);
		expect(mockListSummaries).not.toHaveBeenCalled();
	});

	it("refuses a body that is not JSON with a 400", async () => {
		const res = await handler(request(new SyntaxError("Unexpected token"), traceViewUrl));
		expect(res.status).toBe(400);
		expect(mockListSummaries).not.toHaveBeenCalled();
	});
});
