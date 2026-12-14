import { parsePromQl } from "@/lib/query/promql/parse";
import { QueryError } from "@/lib/query/errors";

function refused(src: string): QueryError {
	try {
		parsePromQl(src);
	} catch (err) {
		expect(err).toBeInstanceOf(QueryError);
		return err as QueryError;
	}
	throw new Error(`expected ${src} to be refused`);
}

describe("parsePromQl — the supported subset", () => {
	it("reads selectors with every matcher", () => {
		expect(parsePromQl('spans_total{service="api", status!="ok", operation=~"GET .*", kind!~"internal|client"}')).toEqual({
			t: "sel",
			metric: "spans_total",
			offset: 0,
			matchers: [
				{ label: "service", op: "=", value: "api" },
				{ label: "status", op: "!=", value: "ok" },
				{ label: "operation", op: "=~", value: "GET .*" },
				{ label: "kind", op: "!~", value: "internal|client" },
			],
		});
	});

	it("reads quoted (UTF-8) metric and label names, and __name__", () => {
		expect(parsePromQl('{"http.server.duration", "service.name"="api"}')).toMatchObject({ t: "sel", metric: "http.server.duration", matchers: [{ label: "service.name", op: "=", value: "api" }] });
		expect(parsePromQl('{__name__="spans_total"}')).toMatchObject({ t: "sel", metric: "spans_total", matchers: [] });
	});

	it("reads range functions, offsets and aggregations", () => {
		const e = parsePromQl("sum by (service) (rate(spans_total[5m] offset 1h))");
		expect(e).toEqual({
			t: "agg",
			op: "sum",
			grouping: ["service"],
			without: false,
			param: null,
			expr: { t: "call", fn: "rate", args: [{ t: "range", metric: "spans_total", matchers: [], offset: 3600, range: 300 }] },
		});
		expect(parsePromQl("sum without (le) (increase(x[1h]))")).toMatchObject({ t: "agg", without: true, grouping: ["le"] });
		expect(parsePromQl("topk(3, sum by (app) (rate(x[5m])))")).toMatchObject({ t: "agg", op: "topk", param: { t: "num", v: 3 } });
	});

	it("reads arithmetic, comparisons with bool and vector matching", () => {
		expect(parsePromQl("a / on(service) b * 100")).toMatchObject({ t: "bin", op: "*", lhs: { t: "bin", op: "/", on: ["service"] }, rhs: { t: "num", v: 100 } });
		expect(parsePromQl("a > bool 2")).toMatchObject({ t: "bin", op: ">", bool: true });
		expect(parsePromQl("a - ignoring(le) b")).toMatchObject({ t: "bin", op: "-", ignoring: ["le"] });
		expect(parsePromQl("-a")).toMatchObject({ t: "neg" });
		expect(parsePromQl("histogram_quantile(0.95, sum by (le) (rate(x_bucket[5m])))")).toMatchObject({ t: "call", fn: "histogram_quantile" });
	});

	it("reads escapes in strings", () => {
		expect(parsePromQl('x{a="q\\"u\\\\o\\n"}')).toMatchObject({ matchers: [{ value: 'q"u\\o\n' }] });
		expect(parsePromQl("x{a=`raw\\n`}")).toMatchObject({ matchers: [{ value: "raw\\n" }] });
	});
});

describe("parsePromQl — refuses what it does not evaluate, by name", () => {
	it.each([
		["x[5m:1m]", "subqueries"],
		["x @ 123", "@ modifier"],
		["a * on(x) group_left b", "group_left"],
		["a and b", "and operator"],
		["a or b", "or operator"],
		["predict_linear(x[5m], 60)", "predict_linear"],
		["label_replace(x, 'a', 'b', 'c', 'd')", "label_replace"],
		["quantile(0.9, x)", "aggregation quantile"],
		["x offset -5m", "negative"],
		['{__name__=~"x.*"}', "regular expression"],
		['{a="b"}', "without a metric name"],
		["sum(x) offset 5m", "offset on something other"],
	])("%s", (src, feature) => {
		const err = refused(src);
		expect(err.status).toBe(400);
		expect(err.code).toBe("unsupported");
		expect(err.message).toContain(feature);
	});

	it("refuses text that is not PromQL, saying where", () => {
		const err = refused("sum(rate(x[5m])");
		expect(err.code).toBe("parse");
		expect(err.status).toBe(400);
		expect(refused("").code).toBe("parse");
		expect(refused("x[5x]").code).toBe("parse");
	});

	it("bounds hostile input", () => {
		expect(refused("x".repeat(5000)).message).toContain("4000");
		expect(refused("(".repeat(40) + "x" + ")".repeat(40)).code).toBe("parse");
		const many = Array.from({ length: 20 }, (_, i) => `m${i}`).join(" + ");
		expect(refused(many).message).toContain("at most 12");
	});
});
