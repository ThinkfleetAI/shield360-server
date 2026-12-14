jest.mock("@/helpers/server/platform", () => ({ EXCLUDE_CODING_AGENT_WHERE: "1" }));

import { buildLocationQuery, indexLocations, pathKey, runtimeOf, samePath, type LocationRow } from "@/lib/platform/cost-of-code/patterns-runtime";

const row = (over: Partial<LocationRow>): LocationRow => ({ app: "shop", file: "src/orders/list.ts", line: 42, calls: 1000, durationNs: 2e9, aiCost: 0, ...over });

describe("matching a finding to its call site", () => {
	it("compares paths without extension and build or source folders", () => {
		expect(pathKey("src/orders/list.ts")).toBe("orders/list");
		expect(pathKey("dist/orders/list.js")).toBe("orders/list");
		expect(pathKey("./build/lib/orders/list.mjs")).toBe("orders/list");
		expect(pathKey("app\\orders\\list.py")).toBe("orders/list");
		expect(samePath("services/api/orders/list", "orders/list")).toBe(true);
		expect(samePath("orders/list", "otherorders/list")).toBe(false);
		expect(samePath("", "orders/list")).toBe(false);
	});

	it("prices a match: model calls at their recorded cost, other calls at the app's compute rate", () => {
		const index = indexLocations([row({ durationNs: 10e9, aiCost: 3 })]);
		const rt = runtimeOf({ app: "shop", file: "src/orders/list.ts", line: 42 }, index, new Map([["shop", 0.5]]), 168);
		expect(rt).toMatchObject({ app: "shop", line: 42, calls: 1000, seconds: 10, aiCost: 3, computeCost: 5, cost: 8 });
		expect(rt!.monthly).toBeCloseTo((8 * 730) / 168, 1);
	});

	it("matches a compiled file within a few lines, nearest line first, own app first", () => {
		const index = indexLocations([
			row({ file: "dist/orders/list.js", line: 44, calls: 10 }),
			row({ file: "dist/orders/list.js", line: 43, calls: 20 }),
			row({ app: "other", file: "dist/orders/list.js", line: 42, calls: 99 }),
			row({ file: "dist/orders/list.js", line: 50, calls: 7 }),
		]);
		const rt = runtimeOf({ app: "shop", file: "src/orders/list.ts", line: 42 }, index, new Map(), 168);
		expect(rt).toMatchObject({ app: "shop", line: 43, calls: 20 });
		// Another app's call site counts when the finding's app has none.
		expect(runtimeOf({ app: "missing", file: "src/orders/list.ts", line: 42 }, index, new Map(), 168)).toMatchObject({ app: "other", calls: 99 });
	});

	it("finds nothing for another file, a far line, or no line", () => {
		const index = indexLocations([row({})]);
		expect(runtimeOf({ app: "shop", file: "src/orders/get.ts", line: 42 }, index, new Map(), 168)).toBeNull();
		expect(runtimeOf({ app: "shop", file: "src/orders/list.ts", line: 60 }, index, new Map(), 168)).toBeNull();
		expect(runtimeOf({ app: "shop", file: "src/orders/list.ts", line: null }, index, new Map(), 168)).toBeNull();
	});

	it("reads only spans with a call site, with bound times", () => {
		const q = buildLocationQuery({ since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-08T00:00:00Z") });
		expect(q.sql).toContain("code.file.path");
		expect(q.sql).toContain("code.line.number");
		expect(q.sql).not.toContain("2026");
	});
});
