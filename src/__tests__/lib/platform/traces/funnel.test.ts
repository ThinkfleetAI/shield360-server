/**
 * SHIELD: trace funnels — the one query a funnel runs (golden SQL: values
 * bound, never in the text), its bounds (window cap, sampling, trace LIMIT,
 * spans per step, timeout settings), and the step math.
 */
import { FUNNEL_LIMITS, FunnelInputError, buildFunnelQuery, funnelResultOf, parseFunnelDefinition, parseFunnelWindow, sampleModulus } from "@/lib/platform/traces/funnel";

const HOUR = 3_600_000;
const def = parseFunnelDefinition({
	steps: [
		{ name: "Checkout", service: "web", operation: "POST /checkout" },
		{ name: "Charge", service: "payments", attributes: [{ key: "payment.provider", op: "equals", value: "stripe" }, { key: "retry", op: "exists" }] },
		{ name: "Failed email", operation: "send", status: "error", attributes: [{ key: "mail.to", op: "contains", value: "'; DROP TABLE x; --" }] },
	],
});

describe("buildFunnelQuery", () => {
	it("is one query, golden", () => {
		const q = buildFunnelQuery(def, { startMs: 1_700_000_000_000, endMs: 1_700_000_000_000 + HOUR }, "db.otel_traces");
		expect(q.sql).toBe(
			[
				"SELECT count() AS entered, countIf(t0 > 0) AS reached0, countIf(t1 > 0) AS reached1, countIf(t2 > 0) AS reached2, quantilesIf(0.5, 0.95)((t1 - t0) / 1000000, t1 > 0) AS gap0, groupArrayIf(5)(TraceId, t0 > 0 AND t1 = 0) AS drop0, quantilesIf(0.5, 0.95)((t2 - t1) / 1000000, t2 > 0) AS gap1, groupArrayIf(5)(TraceId, t1 > 0 AND t2 = 0) AS drop1, groupArrayIf(5)(TraceId, t2 > 0) AS done",
				"FROM (",
				"  SELECT TraceId, a0[1] AS t0, if(t0 = 0, toInt64(0), arrayFirst(x -> x >= t0, a1)) AS t1, if(t1 = 0, toInt64(0), arrayFirst(x -> x >= t1, a2)) AS t2",
				"  FROM (",
				"    SELECT TraceId, arraySort(groupArrayIf(50)(toUnixTimestamp64Nano(Timestamp), (ServiceName = {s0_service:String}) AND (SpanName = {s0_op:String}))) AS a0, arraySort(groupArrayIf(50)(toUnixTimestamp64Nano(Timestamp), (ServiceName = {s1_service:String}) AND (SpanAttributes[{s1_a0_k:String}] = {s1_a0_v:String}) AND (mapContains(SpanAttributes, {s1_a1_k:String})))) AS a1, arraySort(groupArrayIf(50)(toUnixTimestamp64Nano(Timestamp), (SpanName = {s2_op:String}) AND (StatusCode IN ('STATUS_CODE_ERROR', 'Error', 'ERROR')) AND (positionCaseInsensitive(SpanAttributes[{s2_a0_k:String}], {s2_a0_v:String}) > 0))) AS a2",
				"    FROM db.otel_traces",
				"    WHERE Timestamp >= fromUnixTimestamp64Milli({startMs:Int64}) AND Timestamp < fromUnixTimestamp64Milli({endMs:Int64}) AND (((ServiceName = {s0_service:String}) AND (SpanName = {s0_op:String})) OR ((ServiceName = {s1_service:String}) AND (SpanAttributes[{s1_a0_k:String}] = {s1_a0_v:String}) AND (mapContains(SpanAttributes, {s1_a1_k:String}))) OR ((SpanName = {s2_op:String}) AND (StatusCode IN ('STATUS_CODE_ERROR', 'Error', 'ERROR')) AND (positionCaseInsensitive(SpanAttributes[{s2_a0_k:String}], {s2_a0_v:String}) > 0)))",
				"    GROUP BY TraceId",
				"    HAVING length(a0) > 0",
				"    LIMIT 100000",
				"  )",
				")",
			].join("\n")
		);
		expect(q.params).toEqual({
			startMs: 1_700_000_000_000,
			endMs: 1_700_000_000_000 + HOUR,
			s0_service: "web",
			s0_op: "POST /checkout",
			s1_service: "payments",
			s1_a0_k: "payment.provider",
			s1_a0_v: "stripe",
			s1_a1_k: "retry",
			s2_op: "send",
			s2_a0_k: "mail.to",
			s2_a0_v: "'; DROP TABLE x; --",
		});
		// No request value is ever in the SQL text.
		for (const v of ["web", "stripe", "DROP TABLE", "POST /checkout"]) expect(q.sql).not.toContain(v);
		expect(q.sample).toBe(1);
	});

	it("is bounded: timeout, group-by cap and a sample for long windows", () => {
		const q = buildFunnelQuery(def, { startMs: 0, endMs: 3 * 86_400_000 }, "t");
		expect(q.settings).toMatchObject({ max_execution_time: FUNNEL_LIMITS.maxExecutionSeconds, timeout_overflow_mode: "throw" });
		expect(q.sql).toContain("cityHash64(TraceId) % 16 = 0");
		expect(q.sample).toBe(16);
		expect(q.sql).toContain(`LIMIT ${FUNNEL_LIMITS.maxTraces}`);
		expect(q.sql).toContain(`groupArrayIf(${FUNNEL_LIMITS.spansPerStep})`);
		expect(sampleModulus(6 * HOUR)).toBe(1);
		expect(sampleModulus(6 * HOUR + 1)).toBe(4);
		expect(sampleModulus(24 * HOUR)).toBe(4);
		expect(sampleModulus(24 * HOUR + 1)).toBe(16);
	});
});

describe("parsing", () => {
	const code = (fn: () => unknown) => {
		try {
			fn();
		} catch (err) {
			return err instanceof FunnelInputError ? `${err.code}@${err.step ?? "-"}` : "other";
		}
		return null;
	};
	it("needs 2 to 8 non-empty steps with valid conditions", () => {
		expect(code(() => parseFunnelDefinition({ steps: [{ service: "a" }] }))).toBe("steps@-");
		expect(code(() => parseFunnelDefinition({ steps: Array.from({ length: 9 }, () => ({ service: "a" })) }))).toBe("steps@-");
		expect(code(() => parseFunnelDefinition({ steps: [{ service: "a" }, {}] }))).toBe("step_empty@1");
		expect(code(() => parseFunnelDefinition({ steps: [{ service: "a" }, { attributes: [{ key: "a b", value: "x" }] }] }))).toBe("attribute_key@1");
		expect(code(() => parseFunnelDefinition({ steps: [{ service: "a" }, { attributes: [{ key: "k", op: "equals" }] }] }))).toBe("attribute_value@1");
		expect(code(() => parseFunnelDefinition({ steps: [{ service: "a" }, { status: "maybe" }] }))).toBe("status@1");
		expect(code(() => parseFunnelDefinition({ steps: [{ service: "a\u0000" }, { service: "b" }] }))).toBe("service@0");
	});
	it("caps the window at 7 days and refuses the future", () => {
		const now = 10 * 86_400_000;
		expect(parseFunnelWindow({ range: "24h" }, now)).toEqual({ startMs: now - 86_400_000, endMs: now });
		expect(code(() => parseFunnelWindow({ start: 0, end: 8 * 86_400_000 }, now))).toBe("window_too_long@-");
		expect(code(() => parseFunnelWindow({ start: now, end: now - 1 }, now))).toBe("window@-");
		expect(code(() => parseFunnelWindow({ start: now - 1000, end: now + 86_400_000 }, now))).toBe("window@-");
		expect(code(() => parseFunnelWindow({ range: "30d" }, now))).toBe("window@-");
	});
});

describe("step math", () => {
	it("turns the answer row into conversion, drop-off, gaps and examples", () => {
		const row = { entered: 100, reached0: 100, reached1: 60, reached2: 15, gap0: [120.5, 900], drop0: ["t1", "t2"], gap1: [40, 80], drop1: ["t3"], done: ["t9"] };
		const r = funnelResultOf(def, row, { startMs: 0, endMs: HOUR }, 4);
		expect(r).toMatchObject({ entered: 100, completed: 15, sample: 4, capped: false });
		expect(r.steps.map((s) => s.reached)).toEqual([100, 60, 15]);
		expect(r.steps.map((s) => s.conversion)).toEqual([1, 0.6, 0.15]);
		expect(r.steps.map((s) => s.fromPrevious)).toEqual([1, 0.6, 0.25]);
		expect(r.steps.map((s) => s.dropped)).toEqual([40, 45, 0]);
		expect(r.steps[0].gapMs).toBeNull();
		expect(r.steps[1].gapMs).toEqual({ p50: 120.5, p95: 900 });
		expect(r.steps[1].examples).toEqual(["t3"]);
		expect(r.steps[2].examples).toEqual(["t9"]);
	});
	it("answers an empty window without dividing by zero", () => {
		const r = funnelResultOf(def, { entered: 0, reached0: 0, reached1: 0, reached2: 0, gap0: [NaN, NaN] }, { startMs: 0, endMs: HOUR }, 1);
		expect(r.steps.map((s) => s.conversion)).toEqual([null, null, null]);
		expect(r.steps[1].gapMs).toEqual({ p50: null, p95: null });
		expect(r.entered).toBe(0);
	});
	it("says when the trace cap was reached", () => {
		expect(funnelResultOf(def, { entered: FUNNEL_LIMITS.maxTraces, reached0: FUNNEL_LIMITS.maxTraces }, { startMs: 0, endMs: HOUR }, 1).capped).toBe(true);
	});
});
