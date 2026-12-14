jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "tenant_a.otel_traces", where: "1 = 1" })),
	scopedWhere: (_scope: unknown, where?: string) => (where ? `(1 = 1) AND (${where})` : "1 = 1"),
	queryScopedTracesSql: jest.fn(),
}));

import { MemoryJsonCache, setSharedJsonCache } from "@/lib/cache/shared-json-cache";
import { queryScopedTracesSql } from "@/lib/platform/traces/clickhouse-read";
import { facetWindow, getTraceFacets } from "@/lib/platform/traces/facets";

// SHIELD: unified explore — span facets scan the whole window, so page loads
// within one minute share one read.

const query = queryScopedTracesSql as jest.Mock;

beforeEach(() => {
	setSharedJsonCache(new MemoryJsonCache());
	query.mockReset();
	query.mockImplementation(async (sql: string) =>
		sql.includes("quantiles") ? { err: null, data: [{ q: [1, 2, 3], max: 4 }] } : { err: null, data: [{ facet: "service", value: "orders", count: 7 }] }
	);
});

afterAll(() => setSharedJsonCache(undefined));

const at = (start: string, end: string) => ({ timeLimit: { type: "24H", start, end }, selectedConfig: {} }) as any;

describe("trace facets cache", () => {
	it("floors both ends of the window to the minute", () => {
		const params = facetWindow(at("2026-11-24T15:27:05.789Z", "2026-11-25T15:27:55.693Z"));
		expect(params.timeLimit.start).toBe("2026-11-24T15:27:00.000Z");
		expect(params.timeLimit.end).toBe("2026-11-25T15:27:00.000Z");
	});

	it("reads once for page loads in the same minute and again for a new minute or filter", async () => {
		const first = await getTraceFacets(at("2026-11-24T15:27:05.789Z", "2026-11-25T15:27:05.789Z"));
		const second = await getTraceFacets(at("2026-11-24T15:27:40.000Z", "2026-11-25T15:27:40.000Z"));
		expect(second).toEqual(first);
		expect(first.facets.service).toEqual([{ value: "orders", count: 7 }]);
		expect(query).toHaveBeenCalledTimes(2);

		await getTraceFacets(at("2026-11-24T15:28:01.000Z", "2026-11-25T15:28:01.000Z"));
		expect(query).toHaveBeenCalledTimes(4);
		await getTraceFacets({ ...at("2026-11-24T15:28:01.000Z", "2026-11-25T15:28:01.000Z"), selectedConfig: { services: ["billing"] } });
		expect(query).toHaveBeenCalledTimes(6);
	});

	it("shares concurrent reads and never passes one reader's abort signal to the shared read", async () => {
		const signal = new AbortController().signal;
		await Promise.all([
			getTraceFacets({ ...at("2026-11-24T16:00:00.000Z", "2026-11-25T16:00:00.000Z"), signal }),
			getTraceFacets(at("2026-11-24T16:00:10.000Z", "2026-11-25T16:00:10.000Z")),
		]);
		expect(query).toHaveBeenCalledTimes(2);
		for (const call of query.mock.calls) expect(call[3]).not.toHaveProperty("abort_signal");
	});

	it("keeps tenants apart", async () => {
		const { traceReadScope } = jest.requireMock("@/lib/platform/traces/clickhouse-read");
		await getTraceFacets(at("2026-11-24T17:00:00.000Z", "2026-11-25T17:00:00.000Z"));
		traceReadScope.mockResolvedValueOnce({ table: "tenant_b.otel_traces", where: "1 = 1" });
		await getTraceFacets(at("2026-11-24T17:00:00.000Z", "2026-11-25T17:00:00.000Z"));
		expect(query).toHaveBeenCalledTimes(4);
	});
});
