/**
 * @jest-environment node
 *
 * SHIELD: in-flight evaluation — coverage rows are batched, hold ids, an
 * outcome and a reason only, and are counted per environment.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { CoverageRecorder, coverageCounts, coverageForSpan, clickhouseTime } from "@/lib/platform/evaluation/in-flight/coverage";

const ref = { traceId: "ab".repeat(16), spanId: "0123456789abcdef", startTime: "2026-10-01 10:00:00", serviceName: "svc" };

beforeEach(() => jest.clearAllMocks());

it("batches rows per tenant and keeps only ids, outcome and a known-shape reason", async () => {
	const write = jest.fn().mockResolvedValue(undefined);
	const recorder = new CoverageRecorder(write);
	recorder.record("t1", ref, "evaluated", "judged");
	recorder.record("t1", { ...ref, spanId: "not-an-id; DROP" }, "failed", "Provider said: hello world");
	recorder.record("t2", ref, "expired", "queue_full");
	expect(write).not.toHaveBeenCalled();
	await recorder.flush();
	expect(write).toHaveBeenCalledTimes(2);
	const [tenant, rows] = write.mock.calls[0];
	expect(tenant).toBe("t1");
	expect(rows).toEqual([
		{ span_id: "0123456789abcdef", trace_id: "ab".repeat(16), span_time: "2026-10-01 10:00:00", service_name: "svc", outcome: "evaluated", reason: "judged" },
		expect.objectContaining({ span_id: "", outcome: "failed", reason: "other" }),
	]);
	expect(recorder.pendingCount()).toBe(0);
});

it("counts by outcome for the period, reading a missing table as nothing yet", async () => {
	(intelligenceDataCollector as jest.Mock).mockResolvedValueOnce({ data: [{ outcome: "evaluated", n: "7" }, { outcome: "expired", n: 2 }, { outcome: "bogus", n: 9 }] });
	expect(await coverageCounts("db-1", "2026-10-01T00:00:00Z", "2026-10-02T00:00:00Z")).toEqual({
		data: { evaluated: 7, skipped: 0, expired: 2, failed: 0, capped: 0 },
	});
	const [params, , tenant] = (intelligenceDataCollector as jest.Mock).mock.calls[0];
	expect(tenant).toBe("db-1");
	expect(params.query).toContain("toDateTime('2026-10-01 00:00:00', 'UTC')");
	(intelligenceDataCollector as jest.Mock).mockResolvedValueOnce({ err: "Code: 60. UNKNOWN_TABLE" });
	expect((await coverageCounts("db-1", "2026-10-01", "2026-10-02")).data?.evaluated).toBe(0);
	expect(await coverageCounts("db-1", "'; DROP TABLE x", "2026-10-02")).toEqual({ err: "time" });
	expect(clickhouseTime("nope")).toBeNull();
});

it("looks up one span only by a well-formed id", async () => {
	expect(await coverageForSpan(undefined, "x' OR 1=1")).toBeNull();
	expect(intelligenceDataCollector).not.toHaveBeenCalled();
	(intelligenceDataCollector as jest.Mock).mockResolvedValueOnce({ data: [{ outcome: "expired", reason: "max_age" }] });
	expect(await coverageForSpan("db-1", "0123456789abcdef")).toEqual({ outcome: "expired", reason: "max_age" });
});
