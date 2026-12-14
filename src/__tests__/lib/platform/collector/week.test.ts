jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
}));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { getWeekActivity, localSlot } from "@/lib/platform/collector/week";

const collector = intelligenceDataCollector as jest.Mock;
const window = { start: new Date("2026-09-14T00:00:00Z"), end: new Date("2026-09-21T00:00:00Z") };

// 2026-09-17 13:00 UTC is a Thursday.
const THU_13_UTC = Date.UTC(2026, 8, 17, 13) / 1000;

beforeEach(() => jest.clearAllMocks());

describe("placing an hour on a machine's local week", () => {
	it("uses the machine's zone, not UTC", () => {
		expect(localSlot(THU_13_UTC, "UTC")).toEqual({ day: 4, hour: 13 });
		expect(localSlot(THU_13_UTC, "America/New_York")).toEqual({ day: 4, hour: 9 });
		expect(localSlot(THU_13_UTC, "Asia/Tokyo")).toEqual({ day: 4, hour: 22 });
		// Across midnight into Friday in Auckland (UTC+12 before its DST starts).
		expect(localSlot(THU_13_UTC, "Pacific/Auckland")).toEqual({ day: 5, hour: 1 });
	});

	it("follows daylight saving", () => {
		// 13:00 UTC is 8am in New York in January, 9am in September.
		expect(localSlot(Date.UTC(2026, 0, 15, 13) / 1000, "America/New_York").hour).toBe(8);
	});
});

describe("the week query", () => {
	function answer(query: string) {
		if (query.includes("argMax(timezone")) {
			return [{ collector_id: "c1", last_host: "mbp", last_user: "ryan", last_zone: "America/New_York", active: "3600" }];
		}
		if (query.includes("app_spans")) {
			return [
				{ collector_id: "c1", h: String(THU_13_UTC), k: "Cursor", seconds: "1800" },
				{ collector_id: "c1", h: String(THU_13_UTC), k: "Google Chrome", seconds: "600" },
			];
		}
		if (query.includes("machine_states")) {
			return [{ collector_id: "c1", h: String(THU_13_UTC), k: "locked", seconds: "900" }];
		}
		return [{ collector_id: "c1", h: String(THU_13_UTC), requests: "4", output_tokens: "1200" }];
	}

	it("builds each machine's week in its own zone, scoped to the tenant and person", async () => {
		collector.mockImplementation(async ({ query }: { query: string }) => ({ data: answer(query), err: null }));
		const { machines, total } = await getWeekActivity(window, "db-1", { userName: "ryan" });

		expect(total).toBe(1);
		const [machine] = machines;
		expect(machine.timezone).toBe("America/New_York");
		expect(machine.hours).toHaveLength(168);
		const thu9 = machine.hours[4 * 24 + 9];
		expect(thu9).toMatchObject({ activeSeconds: 2400, lockedSeconds: 900, requests: 4, outputTokens: 1200 });
		expect(thu9.topApps.map((a) => a.app)).toEqual(["Cursor", "Google Chrome"]);

		for (const [{ query }] of collector.mock.calls) {
			expect(query).toContain("database_config_id = 'db-1'");
			expect(query).toContain("user_name = 'ryan'");
		}
	});

	it("places a machine that reports no zone in UTC", async () => {
		collector.mockImplementation(async ({ query }: { query: string }) => ({
			data: query.includes("argMax(timezone")
				? [{ collector_id: "c1", last_host: "old", last_user: "x", last_zone: "", active: "1" }]
				: [],
			err: null,
		}));
		const { machines } = await getWeekActivity(window, "db-1");
		expect(machines[0].timezone).toBe("UTC");
	});

	// ClickHouse resolves a WHERE on user_name/host_name to a SELECT alias of the
	// same name; an aggregate there is rejected. Keep the aliases distinct.
	it("never aliases an aggregate with a column the filters use", async () => {
		collector.mockResolvedValue({ data: [], err: null });
		await getWeekActivity(window, "db-1", { userName: "ryan", hostName: "mbp" });
		const { query } = collector.mock.calls[0][0];
		expect(query).not.toMatch(/AS (user_name|host_name|timezone)\b/);
	});

	it("asks for nothing more when no machine reported", async () => {
		collector.mockResolvedValue({ data: [], err: null });
		await expect(getWeekActivity(window, "db-1")).resolves.toEqual({ machines: [], total: 0 });
		expect(collector).toHaveBeenCalledTimes(1);
	});

	// SHIELD: reinstalling the collector enrols the machine again under a new
	// id. The page drew one grid per enrolment: the same Mac three times.
	it("draws one grid per machine, merging every enrolment of it", async () => {
		const FRI_13_UTC = THU_13_UTC + 24 * 3600;
		collector.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("argMax(timezone")) {
				return {
					data: [
						{ collector_id: "old", last_host: "MBP.local", last_user: "ryan", last_zone: "UTC", last_at: "100", active: "1000" },
						{ collector_id: "new", last_host: "mbp.local", last_user: "Ryan", last_zone: "America/New_York", last_at: "300", active: "2000" },
						{ collector_id: "mid", last_host: "mbp.local", last_user: "ryan", last_zone: "UTC", last_at: "200", active: "500" },
						{ collector_id: "other", last_host: "linux-box", last_user: "ryan", last_zone: "UTC", last_at: "300", active: "100" },
					],
					err: null,
				};
			}
			if (query.includes("app_spans")) {
				return {
					data: [
						{ collector_id: "old", h: String(THU_13_UTC), k: "Cursor", seconds: "600" },
						{ collector_id: "new", h: String(THU_13_UTC), k: "Cursor", seconds: "1200" },
						{ collector_id: "mid", h: String(FRI_13_UTC), k: "Slack", seconds: "300" },
					],
					err: null,
				};
			}
			return { data: [], err: null };
		});
		const { machines, total } = await getWeekActivity(window, "db-1");

		expect(total).toBe(2);
		expect(machines).toHaveLength(2);
		const [mbp] = machines;
		// Named by its newest enrolment, which also gives the zone.
		expect(mbp).toMatchObject({ collectorId: "new", hostName: "mbp.local", timezone: "America/New_York" });
		expect(mbp.collectorIds.sort()).toEqual(["mid", "new", "old"]);
		// Thursday 9am New York holds both enrolments' time; Friday's comes from the third.
		expect(mbp.hours[4 * 24 + 9].activeSeconds).toBe(1800);
		expect(mbp.hours[5 * 24 + 9].activeSeconds).toBe(300);
		// Every enrolment's rows were asked for.
		const spansQuery = collector.mock.calls.map(([c]) => c.query).find((q: string) => q.includes("app_spans"));
		for (const id of ["old", "new", "mid", "other"]) expect(spansQuery).toContain(`'${id}'`);
	});
});
