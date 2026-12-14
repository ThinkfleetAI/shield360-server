import { comparePeak, podsOf } from "@/lib/platform/compute-cost/peak";

describe("what runs at the peak", () => {
	it("takes 1 to 20 Kubernetes pod names and nothing else", () => {
		expect(podsOf({ pods: ["api-7d9f8b6c5-x2kq4", "api-7d9f8b6c5-x2kq4", "db-0"] })).toEqual(["api-7d9f8b6c5-x2kq4", "db-0"]);
		for (const bad of [null, {}, { pods: [] }, { pods: "api" }, { pods: ["API"] }, { pods: ["a'; DROP"] }, { pods: [7] }, { pods: Array.from({ length: 21 }, (_, i) => `p${i}`) }]) {
			expect(podsOf(bad)).toBeNull();
		}
	});

	it("names the request whose share at the peak is far above its usual one", () => {
		const report = comparePeak(
			[
				{ pod: "api-1", at: "2026-11-01T02:00:00.000Z", memoryBytes: 3e9 },
				{ pod: "api-2", at: "2026-11-01T02:01:00.000Z", memoryBytes: 3.2e9 },
			],
			[6e8, 7e8],
			[
				{ key: "shop\tPOST /export", requests: 6 },
				{ key: "shop\tGET /orders", requests: 4 },
			],
			[
				{ key: "shop\tGET /orders", requests: 990 },
				{ key: "shop\tPOST /export", requests: 10 },
			]
		);
		expect(report.peaks[0].memoryBytes).toBe(3.2e9);
		expect(report.typicalBytes).toBe(7e8);
		expect(report.suspects).toHaveLength(1);
		expect(report.suspects[0]).toMatchObject({ app: "shop", request: "POST /export", atPeak: 6, peakShare: 0.6, usualShare: 0.01, lift: 60 });
		expect(report.noTraces).toBe(false);
	});

	it("puts a request seen only at the peak first, and falls back to the most common when nothing stands out", () => {
		const only = comparePeak([], [], [{ key: "jobs\tnightly", requests: 1 }, { key: "shop\tGET /", requests: 5 }], [{ key: "shop\tGET /", requests: 50 }]);
		expect(only.suspects[0]).toMatchObject({ request: "nightly", lift: null, usualShare: 0 });
		const flat = comparePeak([], [], [{ key: "shop\tGET /", requests: 5 }, { key: "shop\tGET /a", requests: 5 }], [{ key: "shop\tGET /", requests: 50 }, { key: "shop\tGET /a", requests: 50 }]);
		expect(flat.suspects.map((s) => s.request)).toEqual(["GET /", "GET /a"]);
	});

	it("says when the pods sent no traces", () => {
		expect(comparePeak([{ pod: "p", at: "x", memoryBytes: 1 }], [1], [], []).noTraces).toBe(true);
	});
});
