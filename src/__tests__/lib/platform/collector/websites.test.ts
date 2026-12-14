jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
}));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { getVisibilityWebsites } from "@/lib/platform/collector/websites";

const collector = intelligenceDataCollector as jest.Mock;
const window = { start: new Date("2026-09-08T00:00:00Z"), end: new Date("2026-09-15T00:00:00Z") };

beforeEach(() => jest.clearAllMocks());

// Answers each query by what it reads, so the order they run in does not matter.
function answer(query: string) {
	if (query.includes("browsing_level")) return [{ collecting: "0" }];
	if (query.includes("AS service_hours")) return [{ service_hours: "2.5", visits: "40", domains: "6" }];
	if (query.includes("GROUP BY service")) return [{ service: "Claude", hours: "2.5", machines: "1", people: "1" }];
	if (query.includes("GROUP BY domain")) {
		return [{ domain: "github.com", visits: "30", machines: "1", people: "1", last_visit: "2026-09-14 10:00:00" }];
	}
	if (query.includes("GROUP BY browser")) return [{ browser: "chrome", visits: "40" }];
	if (query.includes("GROUP BY user_name ORDER BY hours")) return [{ user_name: "alice", hours: "2.5" }];
	if (query.includes("GROUP BY user_name ORDER BY visits")) return [{ user_name: "bob", visits: "40", domains: "6" }];
	return [];
}

describe("websites", () => {
	beforeEach(() => {
		collector.mockImplementation(async ({ query }: { query: string }) => ({ data: answer(query), err: null }));
	});

	it("scopes every query to the tenant and the chosen computer", async () => {
		await getVisibilityWebsites(window, "db-1", { hostName: "mbp-7" });
		expect(collector).toHaveBeenCalledTimes(7);
		for (const [{ query }] of collector.mock.calls) {
			expect(query).toContain("database_config_id = 'db-1'");
			expect(query).toContain("host_name = 'mbp-7'");
		}
	});

	it("keeps hours and visits apart, and lists people from either source", async () => {
		const result = await getVisibilityWebsites(window, "db-1");
		expect(result.totals).toEqual({ serviceHours: 2.5, visits: 40, domains: 6 });
		expect(result.services[0]).toMatchObject({ service: "Claude", hours: 2.5 });
		expect(result.domains[0]).toMatchObject({ domain: "github.com", visits: 30 });
		expect(result.people).toEqual([
			{ userName: "alice", serviceHours: 2.5, visits: 0, domains: 0 },
			{ userName: "bob", serviceHours: 0, visits: 40, domains: 6 },
		]);
	});

	it("says when browsing collection is off everywhere", async () => {
		expect((await getVisibilityWebsites(window, "db-1")).browsingCollected).toBe(false);
	});
});
