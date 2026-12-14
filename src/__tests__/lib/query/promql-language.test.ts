import { completionsAt } from "@/components/(playground)/query/promql-language";

const sources = [
	{ name: "spans_total", labels: ["service", "status"], detail: "" },
	{ name: "edge_events_total", labels: ["category", "rule"], detail: "" },
];

describe("PromQL completion", () => {
	it("offers a source's labels inside its braces", () => {
		expect(completionsAt("rate(spans_total{", sources).map((c) => c.label)).toEqual(["service", "status"]);
	});
	it("offers the named sources' labels in by (…)", () => {
		expect(completionsAt("sum by (", sources).map((c) => c.label)).toEqual([]);
		expect(completionsAt("sum(rate(edge_events_total[5m])) by (", sources).map((c) => c.label)).toEqual(["category", "rule"]);
	});
	it("offers sources, functions and keywords elsewhere", () => {
		const labels = completionsAt("sum(", sources).map((c) => c.label);
		expect(labels).toEqual(expect.arrayContaining(["spans_total", "edge_events_total", "rate", "histogram_quantile", "topk", "by"]));
	});
});
