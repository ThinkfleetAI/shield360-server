/**
 * SHIELD: trace compare — spans are matched by position (parent, service ·
 * name, occurrence), not id; the diff marks added, missing and changed
 * spans, duration deltas and error changes, in tree order.
 */
import { COMPARE_LIMITS, compareSpanOf, compareTraces, isNotableDelta, isTraceIdParam, keyedTree, type CompareSpan } from "@/lib/platform/traces/compare";

const span = (id: string, parent: string, name: string, startMs: number, durationMs: number, error = false, service = "api"): CompareSpan => ({ spanId: id, parentSpanId: parent, name, service, startMs, durationMs, error });

describe("compareTraces", () => {
	const A = [span("a1", "", "GET /order", 0, 100), span("a2", "a1", "SELECT orders", 5, 10, false, "db"), span("a3", "a1", "SELECT orders", 20, 10, false, "db"), span("a4", "a1", "cache.get", 40, 2, false, "redis")];
	const B = [
		span("b1", "", "GET /order", 1000, 300),
		span("b2", "b1", "SELECT orders", 1005, 11, false, "db"),
		span("b3", "b1", "SELECT orders", 1020, 200, true, "db"),
		span("b5", "b1", "http POST /fraud", 1250, 40, false, "fraud"),
		span("b6", "b5", "score", 1255, 30, false, "fraud"),
	];

	it("matches by position and marks each change", () => {
		const { rows, summary } = compareTraces(A, B);
		expect(rows.map((r) => [r.name, r.status, r.depth])).toEqual([
			["GET /order", "changed", 0],
			["SELECT orders", "same", 1],
			["SELECT orders", "changed", 1],
			["cache.get", "missing", 1],
			["http POST /fraud", "added", 1],
			["score", "added", 2],
		]);
		expect(rows[0].deltaMs).toBe(200);
		expect(rows[2]).toMatchObject({ deltaMs: 190, errorChange: "new_error" });
		expect(rows[1].a?.startOffsetMs).toBe(5);
		expect(rows[1].b?.startOffsetMs).toBe(5);
		expect(summary).toMatchObject({ added: 2, missing: 1, changed: 2, newErrors: 1, fixedErrors: 0, truncated: false });
		expect(summary.a).toEqual({ spans: 4, durationMs: 100, errors: 0 });
		expect(summary.b).toEqual({ spans: 5, durationMs: 300, errors: 1 });
	});

	it("reports an error that went away as fixed", () => {
		const { rows, summary } = compareTraces([span("x", "", "job", 0, 10, true)], [span("y", "", "job", 0, 10, false)]);
		expect(rows[0]).toMatchObject({ status: "changed", errorChange: "fixed" });
		expect(summary.fixedErrors).toBe(1);
	});

	it("treats small duration changes as the same", () => {
		expect(isNotableDelta(100, 110)).toBe(false);
		expect(isNotableDelta(100, 130)).toBe(true);
		expect(isNotableDelta(1, 3)).toBe(false);
	});

	it("places orphans under the root and survives cycles", () => {
		const tree = keyedTree([span("a", "missing-parent", "x", 0, 1), span("b", "b", "self", 0, 1), span("c", "d", "loop1", 0, 1), span("d", "c", "loop2", 0, 1)]);
		const keys = tree.map((n) => n.key);
		expect(keys).toContain("/api · x#1");
		expect(keys).toContain("/api · self#1");
	});

	it("caps each side and says so", () => {
		const many = Array.from({ length: COMPARE_LIMITS.spans + 5 }, (_, i) => span(`s${i}`, "", "op", i, 1));
		const { rows, summary } = compareTraces(many, many);
		expect(summary.truncated).toBe(true);
		expect(rows.length).toBe(COMPARE_LIMITS.spans);
	});
});

describe("helpers", () => {
	it("reads a normalized span", () => {
		expect(compareSpanOf({ spanId: "s", parentSpanId: "", name: "n", serviceName: "svc", timestamp: "2026-11-18T00:00:00.000Z", durationNs: 2_500_000, statusCode: "STATUS_CODE_ERROR" })).toEqual({
			spanId: "s",
			parentSpanId: "",
			name: "n",
			service: "svc",
			startMs: Date.parse("2026-11-18T00:00:00.000Z"),
			durationMs: 2.5,
			error: true,
		});
	});
	it("accepts only trace-id-shaped values", () => {
		expect(isTraceIdParam("4bf92f3577b34da6a3ce929d0e0e4736")).toBe(true);
		expect(isTraceIdParam("x' OR 1=1")).toBe(false);
		expect(isTraceIdParam("short")).toBe(false);
		expect(isTraceIdParam("a".repeat(65))).toBe(false);
	});
});
