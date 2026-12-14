/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (_access: unknown, handler: unknown) => handler,
}));
jest.mock("@/lib/audit/route", () => ({
	withAccessLog: (_event: unknown, handler: unknown) => handler,
}));
jest.mock("@/constants/shield360-context", () => ({
	getRequestEnvironment: () => "default",
}));
jest.mock("@/lib/platform/traces/read", () => ({
	getTraceSpanRecord: jest.fn(),
}));
jest.mock("@/lib/platform/evaluation", () => ({
	getEvaluationSummaryForSpanId: jest.fn(),
}));

import { GET } from "@/app/api/metrics/request/span/[id]/route";
import { getTraceSpanRecord } from "@/lib/platform/traces/read";
import { getEvaluationSummaryForSpanId } from "@/lib/platform/evaluation";

// The span the detail panel opens. Whatever goes wrong, the panel gets an
// answer it can show: the span, or why there is none.

const get = (id: string, qs = "") =>
	(GET as unknown as (r: Request, c: unknown) => Promise<Response>)(
		new Request(`http://localhost/api/telemetry/request/span/${id}${qs}`),
		{ params: { id } }
	);

beforeEach(() => jest.clearAllMocks());

describe("GET /api/telemetry/request/span/[id]", () => {
	it("still answers with the span when the evaluation summary fails", async () => {
		(getTraceSpanRecord as jest.Mock).mockResolvedValue({
			err: null,
			record: { SpanId: "s1", TraceId: "t1" },
		});
		(getEvaluationSummaryForSpanId as jest.Mock).mockRejectedValue(
			new Error("evaluation table missing")
		);

		const res = await get("s1", "?traceId=t1");
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.record).toEqual({ SpanId: "s1", TraceId: "t1" });
		expect(body.evaluationSummary).toBeUndefined();
		expect(getTraceSpanRecord).toHaveBeenCalledWith("s1", {
			traceId: "t1",
			environment: "default",
		});
	});

	it("says the span was not found, so the panel can explain instead of going blank", async () => {
		(getTraceSpanRecord as jest.Mock).mockResolvedValue({
			err: "Span not found in the selected trace and telemetry source",
			notFound: true,
			record: undefined,
		});
		(getEvaluationSummaryForSpanId as jest.Mock).mockResolvedValue(null);

		const body = await (await get("s1", "?traceId=t-other")).json();
		expect(body).toEqual({
			err: "Span not found in the selected trace and telemetry source",
			notFound: true,
		});
	});
});
