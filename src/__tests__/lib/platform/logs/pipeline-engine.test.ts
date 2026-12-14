// SHIELD: log pipelines — checking a pipeline, and running one on decoded
// OTLP log records: parse, remap, drop, redact, set severity, budgets, and
// failures that never lose a line.

import { parseLogPipeline, storedLogPipeline } from "@/lib/platform/logs/pipeline/model";
import { compileLogPipeline, runOnLogsRequest, previewLogPipeline, severityFromText, MAX_FIELD_CHARS, PIPELINE_FAILED_ATTRIBUTE, PIPELINE_SKIPPED_ATTRIBUTE } from "@/lib/platform/logs/pipeline/engine";
import { expandGrok } from "@/lib/platform/logs/pipeline/grok";

type Obj = Record<string, any>;

function compiled(processors: unknown[]) {
	const [err, config] = parseLogPipeline({ processors });
	if (err || !config) throw new Error(err || "invalid");
	return compileLogPipeline(config, 3);
}

function request(lines: Array<string | Obj>, service = "checkout"): Obj {
	return {
		resourceLogs: [
			{
				resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
				scopeLogs: [{ logRecords: lines.map((l) => (typeof l === "string" ? { body: { stringValue: l }, attributes: [] } : l)) }],
			},
		],
	};
}
const records = (req: Obj): Obj[] => req.resourceLogs[0].scopeLogs[0].logRecords;
const attr = (record: Obj, key: string) => record.attributes.find((a: Obj) => a.key === key)?.value?.stringValue;

describe("parseLogPipeline", () => {
	it("accepts each step type and keeps the order", () => {
		const [err, config] = parseLogPipeline({
			processors: [
				{ id: "a", type: "parse_json", messageKey: "msg" },
				{ id: "b", type: "parse_regex", pattern: "(?P<ip>\\d+\\.\\d+\\.\\d+\\.\\d+)" },
				{ id: "c", type: "parse_grok", pattern: "%{IP:client.ip} %{METHOD:http.method}" },
				{ id: "d", type: "remap", mappings: [{ from: "lvl", to: "level" }] },
				{ id: "e", type: "drop", when: [{ field: "body", op: "contains", value: "healthz" }] },
				{ id: "f", type: "redact", builtin: "email", target: "all" },
				{ id: "g", type: "set_severity", fromKey: "level" },
			],
		});
		expect(err).toBeNull();
		expect(config?.processors.map((p) => p.id)).toEqual(["a", "b", "c", "d", "e", "f", "g"]);
	});

	it("refuses patterns RE2 cannot run in linear time, and other bad steps", () => {
		const bad = [
			{ id: "a", type: "parse_regex", pattern: "(?P<x>a)\\1" },
			{ id: "a", type: "parse_regex", pattern: "(?=a)(?P<x>a)" },
			{ id: "a", type: "parse_regex", pattern: "abc" },
			{ id: "a", type: "parse_regex", pattern: "(?P<x>a)" + "a".repeat(600) },
			{ id: "a", type: "parse_grok", pattern: "%{NOPE:x}" },
			{ id: "a", type: "drop" },
			{ id: "a", type: "remap", mappings: [{ from: "x", to: "shield360.app" }] },
			{ id: "a", type: "redact", pattern: "(a" },
			{ id: "a", type: "set_severity", level: "LOUD" },
			{ id: "a b", type: "drop", when: [{ field: "body", op: "exists" }] },
			{ id: "a", type: "nope" },
		];
		for (const step of bad) expect(parseLogPipeline({ processors: [step] })[0]).toEqual(expect.stringContaining("Step 1"));
		expect(parseLogPipeline({ processors: [{ id: "a", type: "drop", when: [{ field: "body", op: "exists" }] }, { id: "a", type: "drop", when: [{ field: "body", op: "exists" }] }] })[0]).toContain("twice");
		expect(parseLogPipeline({ processors: Array.from({ length: 21 }, (_, i) => ({ id: `s${i}`, type: "redact", builtin: "email" })) })[0]).toContain("20");
		expect(parseLogPipeline("x")[0]).toBeTruthy();
	});

	it("reads back stored steps that still check, leaving out ones that do not", () => {
		const config = storedLogPipeline(true, [{ id: "ok", type: "redact", builtin: "email" }, { id: "bad", type: "nope" }]);
		expect(config.processors.map((p) => p.id)).toEqual(["ok"]);
	});
});

describe("grok", () => {
	it("expands library patterns into numbered groups, author groups non-capturing", () => {
		const g = expandGrok("(x|y) %{IP:client.ip} (?P<z>q) %{WORD}");
		expect(g.ok && g.fields).toEqual(["client.ip"]);
		expect(g.ok && g.regex.startsWith("(?:x|y)")).toBe(true);
		expect(g.ok && g.regex).toContain("(?:q)");
	});
});

describe("runOnLogsRequest", () => {
	it("parses JSON into attributes and takes the message as the body", () => {
		const pipeline = compiled([{ id: "j", type: "parse_json", messageKey: "msg" }, { id: "s", type: "set_severity", fromKey: "level" }]);
		const req = request([JSON.stringify({ msg: "payment failed", level: "error", http: { status: 502 }, shield360: { app: "spoof" } }), "plain text"]);
		const counts = runOnLogsRequest(pipeline, req);
		const [first, second] = records(req);
		expect(first.body).toEqual({ stringValue: "payment failed" });
		expect(attr(first, "level")).toBe("error");
		expect(attr(first, "http.status")).toBe("502");
		expect(attr(first, "shield360.app")).toBeUndefined();
		expect(first.severityText).toBe("ERROR");
		expect(first.severityNumber).toBe(17);
		expect(second.body).toEqual({ stringValue: "plain text" });
		expect(counts).toEqual({ seen: 2, dropped: 0, failed: 0, skipped: 0 });
	});

	it("parses with grok and regex, remaps, and drops only matching lines (counted)", () => {
		const pipeline = compiled([
			{ id: "g", type: "parse_grok", pattern: "^%{IP:client.ip} %{METHOD:http.method} %{URIPATHPARAM:http.target} %{STATUS:code}" },
			{ id: "r", type: "remap", mappings: [{ from: "code", to: "http.status_code" }] },
			{ id: "d", type: "drop", when: [{ field: "attribute", key: "http.target", op: "starts_with", value: "/healthz" }] },
			{ id: "x", type: "parse_regex", pattern: "id=(?P<order_id>\\d+)" },
		]);
		const req = request(["10.0.0.7 GET /checkout?id=42 500", "10.0.0.8 GET /healthz 200"]);
		const counts = runOnLogsRequest(pipeline, req);
		expect(records(req)).toHaveLength(1);
		const [line] = records(req);
		expect(attr(line, "client.ip")).toBe("10.0.0.7");
		expect(attr(line, "http.status_code")).toBe("500");
		expect(attr(line, "code")).toBeUndefined();
		expect(attr(line, "order_id")).toBe("42");
		expect(counts.dropped).toBe(1);
		expect(counts.seen).toBe(2);
	});

	it("redacts the body and string attributes before anything is stored", () => {
		const pipeline = compiled([{ id: "e", type: "redact", builtin: "email" }, { id: "c", type: "redact", pattern: "secret-\\w+", replacement: "$x", target: "body" }]);
		const req = request([{ body: { stringValue: "mail ana@example.com secret-abc" }, attributes: [{ key: "user", value: { stringValue: "bo@example.org" } }, { key: "n", value: { intValue: "4" } }] }]);
		runOnLogsRequest(pipeline, req);
		const [line] = records(req);
		expect(line.body.stringValue).toBe("mail [REDACTED:email] $x");
		expect(attr(line, "user")).toBe("[REDACTED:email]");
		expect(line.attributes.find((a: Obj) => a.key === "n").value).toEqual({ intValue: "4" });
	});

	it("applies conditions, including the service and level", () => {
		const pipeline = compiled([{ id: "d", type: "drop", when: [{ field: "service", op: "equals", value: "checkout" }, { field: "severity", op: "equals", value: "debug" }] }]);
		const req = request([{ body: { stringValue: "a" }, severityText: "DEBUG" }, { body: { stringValue: "b" }, severityNumber: "SEVERITY_NUMBER_INFO" }, { body: { stringValue: "c" }, severityNumber: 5 }]);
		runOnLogsRequest(pipeline, req);
		expect(records(req).map((r) => r.body.stringValue)).toEqual(["b"]);
	});

	it("skips parsing a field over the size limit and says so on the line", () => {
		const pipeline = compiled([{ id: "j", type: "parse_json" }]);
		const big = JSON.stringify({ a: "x".repeat(MAX_FIELD_CHARS) });
		const req = request([big]);
		const counts = runOnLogsRequest(pipeline, req);
		expect(counts.skipped).toBe(1);
		expect(attr(records(req)[0], PIPELINE_SKIPPED_ATTRIBUTE)).toBe("size");
		expect(records(req)[0].body.stringValue).toBe(big);
	});

	it("past the time budget runs only redaction, and keeps every line", () => {
		const pipeline = compiled([{ id: "j", type: "parse_json" }, { id: "e", type: "redact", builtin: "email" }]);
		let t = 0;
		const req = request([JSON.stringify({ a: 1 }), JSON.stringify({ to: "ana@example.com" })]);
		const counts = runOnLogsRequest(pipeline, req, 10, () => (t += 20));
		expect(records(req)).toHaveLength(2);
		expect(counts.skipped).toBe(2);
		expect(attr(records(req)[1], "to")).toBeUndefined();
		expect(records(req)[1].body.stringValue).toContain("[REDACTED:email]");
	});

	it("a failing step keeps the line, marks it and counts it; a failing redaction fails closed", () => {
		const pipeline = compiled([{ id: "r", type: "remap", mappings: [{ from: "a", to: "b" }] }, { id: "e", type: "redact", builtin: "email" }]);
		// Sabotage both steps for this test only.
		(pipeline.steps[0].p as Obj).mappings = null;
		(pipeline.steps[1] as Obj).re = { matcher: () => { throw new Error("boom"); } };
		const req = request([{ body: { stringValue: "ana@example.com" }, attributes: [{ key: "a", value: { stringValue: "1" } }] }]);
		const counts = runOnLogsRequest(pipeline, req);
		const [line] = records(req);
		expect(counts.failed).toBe(1);
		expect(counts.lastFailure).toBe("e");
		expect(attr(line, PIPELINE_FAILED_ATTRIBUTE)).toBe("r,e");
		expect(line.body.stringValue).not.toContain("ana@example.com");
	});

	it("ignores markers a sender set itself", () => {
		const pipeline = compiled([{ id: "e", type: "redact", builtin: "email" }]);
		const req = request([{ body: { stringValue: "x" }, attributes: [{ key: PIPELINE_FAILED_ATTRIBUTE, value: { stringValue: "spoof" } }] }]);
		runOnLogsRequest(pipeline, req);
		expect(attr(records(req)[0], PIPELINE_FAILED_ATTRIBUTE)).toBeUndefined();
	});

	it("does nothing when the pipeline is off", () => {
		const [, config] = parseLogPipeline({ enabled: false, processors: [{ id: "d", type: "drop", when: [{ field: "body", op: "exists" }] }] });
		const req = request(["a"]);
		expect(runOnLogsRequest(compileLogPipeline(config!), req).seen).toBe(0);
		expect(records(req)).toHaveLength(1);
	});

	it("matches hostile input in linear time", () => {
		const pipeline = compiled([{ id: "d", type: "drop", when: [{ field: "body", op: "matches", value: "(a+)+b" }] }]);
		const req = request(["a".repeat(MAX_FIELD_CHARS) + "!"]);
		const started = Date.now();
		runOnLogsRequest(pipeline, req);
		expect(Date.now() - started).toBeLessThan(2000);
		expect(records(req)).toHaveLength(1);
	});
});

describe("preview", () => {
	it("shows what each sample becomes", () => {
		const pipeline = compiled([{ id: "j", type: "parse_json", messageKey: "msg" }, { id: "d", type: "drop", when: [{ field: "body", op: "contains", value: "noise" }] }]);
		const [a, b] = previewLogPipeline(pipeline, [{ body: '{"msg":"hello","k":"v"}' }, { body: "noise" }]);
		expect(a.output).toEqual({ body: "hello", severityText: "", attributes: { k: "v" } });
		expect(b.dropped).toBe(true);
		expect(b.output).toBeNull();
	});
});

it("reads levels from common words and numbers", () => {
	expect(["warning", "ERR", "17", "crit", "notice", "x"].map(severityFromText)).toEqual(["WARN", "ERROR", "ERROR", "FATAL", "INFO", null]);
});
