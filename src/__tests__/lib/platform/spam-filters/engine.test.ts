// SHIELD: spam filters — the matcher, keep errors, deterministic sampling by
// trace id, monitor-only (dry run), whole traces, the security guard, and the
// counts (RED of what was dropped, measured before it was dropped).

import { compileSpamFilters, fnv1a, runSpamFilters, sampledIn, traceIdHex, filterTraces } from "@/lib/platform/spam-filters/engine";
import type { SpamFilterRule } from "@/lib/platform/spam-filters/model";

const rule = (over: Partial<SpamFilterRule> = {}): SpamFilterRule => ({
	id: "rule00001",
	position: 0,
	name: "health",
	signal: "spans",
	conditions: [{ field: "http.route", op: "equals", value: "/healthz" }],
	action: "drop",
	keepErrors: true,
	mode: "enforce",
	enabled: true,
	...over,
});

const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });
let n = 0;
const span = (over: Record<string, unknown> = {}) => ({
	traceId: (++n).toString(16).padStart(32, "0"),
	spanId: n.toString(16).padStart(16, "0"),
	name: "GET /healthz",
	startTimeUnixNano: "1000000000",
	endTimeUnixNano: "1005000000",
	attributes: [attr("http.route", "/healthz")],
	...over,
});
const traces = (spans: unknown[], service = "api") => ({
	resourceSpans: [{ resource: { attributes: [attr("service.name", service)] }, scopeSpans: [{ spans }] }],
});
const spansOf = (req: any) => req.resourceSpans[0].scopeSpans[0].spans;

describe("spans", () => {
	it("drops what matches and keeps everything else", () => {
		const req = traces([span(), span({ name: "GET /orders", attributes: [attr("http.route", "/orders")] })]);
		const counts = runSpamFilters(compileSpamFilters([rule()]), "traces", req);
		expect(spansOf(req).map((s: any) => s.name)).toEqual(["GET /orders"]);
		expect(counts.get("rule00001")).toMatchObject({ matched: 1, dropped: 1, wouldDrop: 0 });
	});

	it("passes everything until a rule exists, and ignores rules that are off", () => {
		const req = traces([span()]);
		expect(runSpamFilters(compileSpamFilters([]), "traces", req).size).toBe(0);
		runSpamFilters(compileSpamFilters([rule({ enabled: false })]), "traces", req);
		expect(spansOf(req)).toHaveLength(1);
	});

	it("needs every condition, and reads resource attributes", () => {
		const r = rule({ conditions: [{ field: "service.name", op: "equals", value: "web" }, { field: "http.route", op: "equals", value: "/healthz" }] });
		const req = traces([span()], "api");
		runSpamFilters(compileSpamFilters([r]), "traces", req);
		expect(spansOf(req)).toHaveLength(1);
		const web = traces([span()], "web");
		runSpamFilters(compileSpamFilters([r]), "traces", web);
		expect(spansOf(web)).toHaveLength(0);
	});

	it("covers every text operator", () => {
		const v = (op: any, value?: string, values?: string[]) => rule({ conditions: [{ field: "span.name", op, value, values }] });
		const one = (r: SpamFilterRule) => {
			const req = traces([span({ name: "GET /healthz" })]);
			runSpamFilters(compileSpamFilters([r]), "traces", req);
			return spansOf(req).length === 0;
		};
		expect(one(v("contains", "health"))).toBe(true);
		expect(one(v("starts_with", "GET"))).toBe(true);
		expect(one(v("ends_with", "/healthz"))).toBe(true);
		expect(one(v("in", undefined, ["x", "GET /healthz"]))).toBe(true);
		expect(one(v("not_equals", "GET /healthz"))).toBe(false);
		expect(one(v("equals", "get /healthz"))).toBe(false);
		expect(one(rule({ conditions: [{ field: "span_attribute", key: "http.route", op: "exists" }] }))).toBe(true);
		expect(one(rule({ conditions: [{ field: "span_attribute", key: "user.id", op: "exists" }] }))).toBe(false);
	});

	it("keeps failing spans when keep errors is on, and counts them as guarded", () => {
		const failing = span({ status: { code: "STATUS_CODE_ERROR" } });
		const req = traces([failing, span({ status: { code: 2 } })]);
		const counts = runSpamFilters(compileSpamFilters([rule()]), "traces", req);
		expect(spansOf(req)).toHaveLength(2);
		expect(counts.get("rule00001")).toMatchObject({ matched: 2, guarded: 2, dropped: 0 });
		const off = traces([span({ status: { code: 2 } })]);
		const c2 = runSpamFilters(compileSpamFilters([rule({ keepErrors: false })]), "traces", off);
		expect(spansOf(off)).toHaveLength(0);
		expect(c2.get("rule00001")?.droppedErrors).toBe(1);
	});

	it("never drops a span carrying Shield360 security attributes", () => {
		const req = traces([span({ attributes: [attr("http.route", "/healthz"), attr("shield360.rasp.rule", "sqli")] })]);
		const counts = runSpamFilters(compileSpamFilters([rule({ keepErrors: false })]), "traces", req);
		expect(spansOf(req)).toHaveLength(1);
		expect(counts.get("rule00001")?.guarded).toBe(1);
	});

	it("monitor-only counts what it would drop and drops nothing", () => {
		const req = traces([span(), span()]);
		const counts = runSpamFilters(compileSpamFilters([rule({ mode: "monitor" })]), "traces", req);
		expect(spansOf(req)).toHaveLength(2);
		expect(counts.get("rule00001")).toMatchObject({ matched: 2, wouldDrop: 2, dropped: 0 });
		expect(counts.get("rule00001")!.bytes).toBeGreaterThan(0);
	});

	it("a monitor-only rule never shadows an enforcing rule after it", () => {
		const req = traces([span()]);
		const counts = runSpamFilters(compileSpamFilters([rule({ id: "monitor01", mode: "monitor" }), rule({ id: "enforce01", position: 1 })]), "traces", req);
		expect(spansOf(req)).toHaveLength(0);
		expect(counts.get("monitor01")?.wouldDrop).toBe(1);
		expect(counts.get("enforce01")?.dropped).toBe(1);
	});

	it("records RED of the dropped spans before they are dropped", () => {
		const req = traces([span(), span({ startTimeUnixNano: "0", endTimeUnixNano: "10000000" })]);
		const c = runSpamFilters(compileSpamFilters([rule()]), "traces", req).get("rule00001")!;
		expect(c.dropped).toBe(2);
		expect(c.droppedDurationMs).toBeCloseTo(15);
	});

	it("drops the rest of a dropped root's trace in the same export, but keeps its errors", () => {
		const trace = "ab".repeat(16);
		const root = span({ traceId: trace, spanId: "1".repeat(16), parentSpanId: "" });
		const child = span({ traceId: trace, parentSpanId: "1".repeat(16), name: "db.query", attributes: [] });
		const failing = span({ traceId: trace, parentSpanId: "1".repeat(16), name: "db.fail", attributes: [], status: { code: 2 } });
		const other = span({ name: "db.query", attributes: [] });
		const req = traces([child, failing, root, other]);
		const c = filterTraces([rule()], req).get("rule00001")!;
		expect(spansOf(req).map((s: any) => s.name)).toEqual(["db.fail", "db.query"]);
		expect(spansOf(req)[1]).toBe(other);
		expect(c.dropped).toBe(2);
	});

	it("samples by trace id: the same trace always gets the same answer, in either encoding", () => {
		const hex = "0af7651916cd43dd8448eb211c80319c";
		const b64 = Buffer.from(hex, "hex").toString("base64");
		expect(traceIdHex(b64)).toBe(hex);
		const r = rule({ action: "sample", keepPercent: 50 });
		const kept = (traceId: string) => {
			const req = traces([span({ traceId, parentSpanId: "ff".repeat(8) })]);
			runSpamFilters(compileSpamFilters([r]), "traces", req);
			return spansOf(req).length === 1;
		};
		expect(kept(hex)).toBe(kept(b64));
		expect(kept(hex)).toBe(kept(hex));
		// Every matching span of one trace together.
		const many = traces(Array.from({ length: 5 }, () => span({ traceId: hex, parentSpanId: "ff".repeat(8) })));
		runSpamFilters(compileSpamFilters([r]), "traces", many);
		expect([0, 5]).toContain(spansOf(many).length);
	});

	it("keeps close to the asked share over many traces", () => {
		let kept = 0;
		for (let i = 0; i < 10_000; i++) if (sampledIn(`rule00001:${i.toString(16).padStart(32, "0")}`, 10)) kept++;
		expect(kept).toBeGreaterThan(800);
		expect(kept).toBeLessThan(1200);
		expect(fnv1a("abc")).toBe(fnv1a("abc"));
	});

	it("stops filtering once the budget is spent and keeps the rest", () => {
		let t = 0;
		const req = traces(Array.from({ length: 200 }, () => span()));
		filterTraces([rule()], req, 5, () => (t += 3));
		expect(spansOf(req).length).toBeLessThan(200);
		expect(spansOf(req).length).toBeGreaterThan(0);
	});
});

describe("logs", () => {
	const record = (over: Record<string, unknown> = {}) => ({ body: { stringValue: "cache hit" }, severityText: "DEBUG", severityNumber: 5, attributes: [], ...over });
	const logs = (records: unknown[], service = "worker") => ({ resourceLogs: [{ resource: { attributes: [attr("service.name", service)] }, scopeLogs: [{ logRecords: records }] }] });
	const debug = rule({ signal: "logs", conditions: [{ field: "service.name", op: "equals", value: "worker" }, { field: "severity", op: "at_most", value: "DEBUG" }] });
	const linesOf = (req: any) => req.resourceLogs[0].scopeLogs[0].logRecords;

	it("drops one service's debug logs by level, from the number or the text", () => {
		const req = logs([record(), record({ severityNumber: undefined, severityText: "trace" }), record({ severityNumber: "SEVERITY_NUMBER_DEBUG2" }), record({ severityNumber: 9, severityText: "INFO" })]);
		const c = runSpamFilters(compileSpamFilters([debug]), "logs", req).get("rule00001")!;
		expect(linesOf(req)).toHaveLength(1);
		expect(c.dropped).toBe(3);
	});

	it("never drops ERROR lines when keep errors is on", () => {
		const r = rule({ signal: "logs", conditions: [{ field: "body", op: "contains", value: "timeout" }] });
		const req = logs([record({ body: { stringValue: "timeout" }, severityNumber: 17 }), record({ body: { stringValue: "timeout" } })]);
		runSpamFilters(compileSpamFilters([r]), "logs", req);
		expect(linesOf(req)).toHaveLength(1);
		expect(linesOf(req)[0].severityNumber).toBe(17);
	});

	it("samples a line with its trace, deterministically", () => {
		const r = rule({ signal: "logs", action: "sample", keepPercent: 50, conditions: [{ field: "body", op: "contains", value: "cache" }] });
		const traceId = "11".repeat(16);
		const req = logs([record({ traceId }), record({ traceId }), record({ traceId })]);
		runSpamFilters(compileSpamFilters([r]), "logs", req);
		expect([0, 3]).toContain(linesOf(req).length);
	});
});

describe("metrics", () => {
	it("drops whole metrics and counts data points", () => {
		const r = rule({ signal: "metrics", conditions: [{ field: "metric.name", op: "starts_with", value: "go_" }] });
		const req = {
			resourceMetrics: [
				{
					resource: { attributes: [attr("service.name", "api")] },
					scopeMetrics: [{ metrics: [{ name: "go_gc_duration", gauge: { dataPoints: [{}, {}, {}] } }, { name: "http.server.duration", histogram: { dataPoints: [{}] } }] }],
				},
			],
		};
		const c = runSpamFilters(compileSpamFilters([r]), "metrics", req).get("rule00001")!;
		expect(req.resourceMetrics[0].scopeMetrics[0].metrics.map((m: any) => m.name)).toEqual(["http.server.duration"]);
		expect(c).toMatchObject({ matched: 3, dropped: 3 });
	});
});
