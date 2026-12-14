import { MAX_COST_PODS, PEAK_LOOKBACK_MS, buildHostHoursQuery, buildInFlightQuery, buildPeakReadingsQuery, buildUsualRequestsQuery, buildNodeHoursQuery, buildPodHoursQuery, buildPodPercentilesQuery, buildPodServicesQuery, clampCompute } from "@/lib/platform/compute-cost/sql";

const window = { since: new Date("2026-10-01T00:00:00Z"), until: new Date("2026-11-01T00:00:00Z") };

describe("compute cost SQL", () => {
	it("clamps the window to its last seven days", () => {
		const w = clampCompute(window);
		expect(w.until).toEqual(window.until);
		expect(w.since.toISOString()).toBe("2026-10-25T00:00:00.000Z");
	});

	it.each([
		["pod hours", buildPodHoursQuery],
		["pod percentiles", buildPodPercentilesQuery],
		["node hours", buildNodeHoursQuery],
		["pod services", buildPodServicesQuery],
		["host hours", buildHostHoursQuery],
		["peak readings", (w: typeof window) => buildPeakReadingsQuery(w, ["api-1"], 3)],
		["usual requests", (w: typeof window) => buildUsualRequestsQuery(w, ["api-1"])],
	])("%s binds every value, names its time range and is limited", (_name, build) => {
		const q = build(window);
		expect(q.sql).toMatch(/LIMIT \d+/);
		expect(q.sql).toMatch(/fromUnixTimestamp64Milli\(\{p\d+:Int64\}\)/);
		// Metric names and times arrive as parameters, never as literals.
		expect(q.sql).not.toContain("'k8s.pod.cpu.usage'");
		expect(q.sql).not.toContain("2026-10");
		expect(Object.keys(q.params).length).toBeGreaterThan(1);
	});

	it("charges each pod hour by hour for the larger of requested and used", () => {
		const q = buildPodHoursQuery(window);
		expect(q.sql).toContain("GROUP BY uid, hour");
		expect(q.sql).toContain("greatest(i_cpuUsed, i_cpuReq) * i_hours");
		expect(q.sql).toContain(`LIMIT ${MAX_COST_PODS + 1}`);
		expect(Object.values(q.params)).toEqual(expect.arrayContaining(["k8s.container.cpu_request", "k8s.pod.memory.working_set"]));
	});

	it("reads hosts from the sum table, counting cores and the memory states that add up to the host", () => {
		const q = buildHostHoursQuery(window);
		expect(q.sql).toContain("FROM otel_metrics_sum");
		expect(q.sql).toContain("uniqExactIf(Attributes['cpu']");
		expect(Object.values(q.params)).toEqual(expect.arrayContaining([["used", "free", "buffered", "cached"]]));
	});

	it("looks a pod's service up over at most the window's last day", () => {
		const q = buildPodServicesQuery(window);
		const times = Object.values(q.params).filter((v) => typeof v === "number") as number[];
		expect(Math.max(...times) - Math.min(...times)).toBe(86_400_000);
	});

	it("looks for requests in flight at each peak, binding every pod and moment", () => {
		const q = buildInFlightQuery([
			{ pod: "api-1", atMs: Date.parse("2026-11-01T02:00:00Z") },
			{ pod: "api-2", atMs: Date.parse("2026-11-01T03:00:00Z") },
		]);
		expect(q.sql).not.toContain("api-1");
		expect(q.sql).toContain("toIntervalNanosecond(Duration)");
		expect(Object.values(q.params)).toEqual(expect.arrayContaining([Date.parse("2026-11-01T02:00:00Z") - PEAK_LOOKBACK_MS, "api-2"]));
	});
});
