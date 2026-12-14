/**
 * @jest-environment node
 *
 * SHIELD: drill-down (drill3) — where Engineering's charts and rows open:
 * a bucket's traces (failed ones too), a release's traces, a pattern's log
 * lines, an error group's every occurrence, and a panel's query in Query.
 */
import { bucketTracesHref, issueOccurrencesHref, patternLogsHref, releaseTracesHref, serviceTracesWindowHref } from "@/lib/apm/drill";
import { decodePanelQueryParam, encodePanelQueryParam, type PanelQuery } from "@/lib/query-dashboards/definition";
import { decodeClauses } from "@/lib/platform/filter-query/state";

const params = (href: string) => new URLSearchParams(href.split("?")[1]);

describe("Engineering drill targets", () => {
	it("a chart bucket opens the service's traces for exactly that bucket, failed ones on the error chart (E2)", () => {
		const href = bucketTracesHref("checkout", Date.parse("2026-11-19T10:00:00Z"), 60_000, true);
		expect(href.startsWith("/logs/traces?")).toBe(true);
		const q = params(href);
		expect(q.get("services")).toBe("checkout");
		expect(q.get("ts")).toBe("2026-11-19T10:00:00.000Z");
		expect(q.get("te")).toBe("2026-11-19T10:01:00.000Z");
		expect(decodeClauses(q.get("fq"))).toEqual([{ scope: "field", key: "status", op: "is", values: ["Error", "STATUS_CODE_ERROR"] }]);
		expect(params(bucketTracesHref("checkout", 0, 1000)).get("fq")).toBeNull();
	});

	it("a release opens its own traces by service.version, never a commit-only release (E15)", () => {
		const href = releaseTracesHref("checkout", "1.4.2", { start: "2026-11-18T00:00:00.000Z", end: "2026-11-19T00:00:00.000Z" })!;
		expect(params(href).get("cf")).toBe("ResourceAttributes|service.version|1.4.2");
		expect(releaseTracesHref("checkout", "commit:abc", { start: "a", end: "b" })).toBeNull();
	});

	it("a log pattern opens its lines, and an operation its traces in the window (E10)", () => {
		expect(patternLogsHref("timeout after", "api")).toBe("/logs?q=timeout+after&services=api");
		const q = params(serviceTracesWindowHref("api", { start: 0, end: 60_000 }, "GET /x"));
		expect(q.get("spanNames")).toBe("GET /x");
		expect(q.get("tr")).toBe("CUSTOM");
		expect(params(serviceTracesWindowHref("api", { start: 5, end: 1 })).get("tr")).toBeNull();
	});

	it("an error group's count opens every occurrence, not only the last trace (E13)", () => {
		const span = issueOccurrencesHref({ source: "span", service: "api", exceptionType: "TimeoutError", message: "x", firstSeen: "2026-11-18T00:00:00Z", lastSeen: "2026-11-19T00:00:00Z" });
		expect(span.startsWith("/logs/traces?")).toBe(true);
		expect(params(span).get("q")).toBe("TimeoutError");
		const log = issueOccurrencesHref({ source: "log", service: "api", exceptionType: "", message: "db down", firstSeen: "bad", lastSeen: "bad" });
		expect(log.startsWith("/logs?")).toBe(true);
		expect(params(log).get("severities")).toBe("ERROR,FATAL");
		expect(params(log).get("tr")).toBeNull();
	});

	it("a dashboard panel's query survives the trip to Query, and a forged one is refused (E17)", () => {
		const q: PanelQuery = { queries: [{ name: "A", type: "promql", expr: "sum(rate(http_requests_total[5m]))" }], formulas: [] };
		expect(decodePanelQueryParam(encodePanelQueryParam(q))).toEqual(q);
		expect(decodePanelQueryParam("not*base64")).toBeNull();
		expect(decodePanelQueryParam(encodePanelQueryParam({ queries: [], formulas: [] } as PanelQuery))).toBeNull();
	});
});
