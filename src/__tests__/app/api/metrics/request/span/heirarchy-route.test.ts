const mockGetTraceHierarchy = jest.fn();
jest.mock("@/lib/platform/traces/read", () => ({
	getTraceHierarchy: (...args: unknown[]) => mockGetTraceHierarchy(...args),
}));
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (_access: unknown, handler: unknown) => handler,
}));

import { GET } from "@/app/api/metrics/request/span/[id]/heirarchy/route";
import { OBSERVABILITY_HIERARCHY_INVALID_OFFSET } from "@/constants/messages/en";

(globalThis as unknown as { Response: { json: unknown } }).Response = {
	json: (body: unknown, init?: ResponseInit) => ({
		status: init?.status ?? 200,
		json: async () => body,
	}),
};

function makeRequest(query: string) {
	return {
		url: `http://localhost/api/metrics/request/span/sel/heirarchy${query}`,
		headers: { get: () => null },
	} as unknown as Request;
}

describe("GET /api/metrics/request/span/[id]/heirarchy", () => {
	beforeEach(() => {
		mockGetTraceHierarchy.mockReset();
		mockGetTraceHierarchy.mockResolvedValue({ err: null, record: { SpanId: "sel" } });
	});

	it("passes the trace, environment and page offset through", async () => {
		const res: any = await (GET as any)(
			makeRequest("?traceId=t1&environment=production&offset=5000"),
			{ params: { id: "sel" } }
		);
		expect(res.status).toBe(200);
		expect(mockGetTraceHierarchy).toHaveBeenCalledWith("sel", {
			traceId: "t1",
			environment: "production",
			offset: 5000,
		});
	});

	it("leaves the offset unset so the page holding the span is chosen", async () => {
		await (GET as any)(makeRequest("?traceId=t1&environment=production"), {
			params: { id: "sel" },
		});
		expect(mockGetTraceHierarchy.mock.calls[0][1].offset).toBeUndefined();
	});

	it.each(["-1", "1.5", "abc", "1e3", "9999999999"])(
		"rejects the offset %s with 400",
		async (offset) => {
			const res: any = await (GET as any)(
				makeRequest(`?traceId=t1&environment=production&offset=${offset}`),
				{ params: { id: "sel" } }
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ err: OBSERVABILITY_HIERARCHY_INVALID_OFFSET });
			expect(mockGetTraceHierarchy).not.toHaveBeenCalled();
		}
	);
});
