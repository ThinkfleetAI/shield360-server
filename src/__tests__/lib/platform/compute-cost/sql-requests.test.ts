jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/helpers/server/platform", () => ({ EXCLUDE_CODING_AGENT_WHERE: "1" }));
jest.mock("@/lib/platform/llm/cost", () => ({ getProviderKeyPath: () => ({ keyPath: "x" }) }));
jest.mock("@/helpers/server/trace", () => ({ getTraceMappingKeyFullPath: () => "x" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { CUSTOMER_SQL } from "@/lib/platform/spend/app-cost";
import { MAX_KEYS_PER_APP, REQUEST_CUSTOMER_SQL, buildRequestSplitQuery, buildRequestTotalsQuery } from "@/lib/platform/compute-cost/sql";

const window = { since: new Date("2026-10-01T00:00:00Z"), until: new Date("2026-11-01T00:00:00Z") };

describe("request time SQL", () => {
	it("reads the customer the same way the AI cost by customer does", () => {
		expect(REQUEST_CUSTOMER_SQL).toBe(CUSTOMER_SQL);
	});

	it("counts only requests, in the clamped window, with bound times", () => {
		const q = buildRequestTotalsQuery(window);
		expect(q.sql).toContain("SpanKind IN ('Server', 'SPAN_KIND_SERVER') OR ParentSpanId = ''");
		expect(q.sql).not.toContain("2026");
		const times = Object.values(q.params) as number[];
		expect(Math.max(...times) - Math.min(...times)).toBe(7 * 86_400_000);
	});

	it.each(["route", "customer"] as const)("keeps the largest keys per app when split by %s", (by) => {
		const q = buildRequestSplitQuery(window, by);
		expect(q.sql).toContain(`LIMIT ${MAX_KEYS_PER_APP} BY app`);
		expect(q.sql).toContain(by === "route" ? "SpanAttributes['http.route']" : "shield360.customer.tenant_id");
	});
});
