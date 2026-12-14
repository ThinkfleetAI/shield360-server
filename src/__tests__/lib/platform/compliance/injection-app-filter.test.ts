/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { getInjectionEventsReport, parseInjectionFilters } from "@/lib/platform/compliance/injection-events";

// SHIELD: security per app — injection detections filtered by app.
const read = intelligenceDataCollector as jest.Mock;
const window = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-08T00:00:00Z") };

beforeEach(() => {
	jest.clearAllMocks();
	read.mockResolvedValue({ err: null, data: [] });
});

it("matches the app column, or a guard check API caller's label, on every query", async () => {
	await getInjectionEventsReport("tenant-a", window, parseInjectionFilters({ app: "Checkout API" }));
	for (const [{ query }] of read.mock.calls) {
		expect(query).toContain("if(app != '', app, if(origin = 'api', client, '')) = 'Checkout API'");
		expect(query).toContain("database_config_id = 'tenant-a'");
	}
});

it("drops a malformed app", () => {
	expect(parseInjectionFilters({ app: "a'b" }).app).toBeUndefined();
});
