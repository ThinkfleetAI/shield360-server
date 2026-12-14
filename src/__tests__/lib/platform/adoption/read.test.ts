/**
 * @jest-environment node
 *
 * SHIELD: adoption & ROI — the reads. Every query carries the tenant's
 * predicate (readCollector refuses one that does not); none reads content
 * (agent actions are counted by type, never their text); and a table that
 * does not exist yet reads as no activity rather than an error.
 */
const mockQueries: string[] = [];
const mockCollector = jest.fn(async ({ query }: { query: string }) => {
	mockQueries.push(query);
	return { data: [] as unknown[] };
});
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...args: [{ query: string }]) => mockCollector(...args), connectorDataCollector: jest.fn(), dataCollector: jest.fn() }));

import { readAdoptionActions, readAdoptionActivity } from "@/lib/platform/adoption/read";

const WINDOW = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-07T23:59:59Z") };

beforeEach(() => {
	mockQueries.length = 0;
	mockCollector.mockClear();
});

it("scopes every activity query to the tenant, on both sources, and reads who, which app and when only", async () => {
	const out = await readAdoptionActivity("cfg_a", WINDOW);
	expect(mockQueries).toHaveLength(5);
	for (const q of mockQueries) {
		expect(q.match(/database_config_id = 'cfg_a'/g)).toHaveLength(2);
		expect(q).toContain("shield360_collector_usage");
		expect(q).toContain("shield360_collector_site_activity");
		expect(q).not.toMatch(/prompt|content|action_text/i);
	}
	expect(out).toMatchObject({ usage: [], appStats: [], overall: { wau: 0, mau: 0, previous: 0 }, daily: [], dailyOverall: [] });
});

it("counts agents' actions by type, never reading their text", async () => {
	await readAdoptionActions("cfg_a", WINDOW);
	const [q] = mockQueries;
	expect(q).toContain("database_config_id = 'cfg_a'");
	expect(q).toContain("shield360_activity_provenance");
	expect(q).not.toContain("action_text");
	expect(q).toMatch(/action_type NOT IN \('session', 'approval', 'model_call', 'ai_request', 'other'\)/);
});

it("reads a table that does not exist yet as no activity", async () => {
	mockCollector.mockResolvedValueOnce({ data: [], err: "Code: 60. DB::Exception: Table shield360.shield360_activity_provenance does not exist. (UNKNOWN_TABLE)" } as never);
	await expect(readAdoptionActions("cfg_a", WINDOW)).resolves.toEqual([]);
});

it("refuses a tenant id that is not one", async () => {
	await expect(readAdoptionActions("cfg_a' OR 1=1 --", WINDOW)).rejects.toThrow();
	expect(mockCollector).not.toHaveBeenCalled();
});
