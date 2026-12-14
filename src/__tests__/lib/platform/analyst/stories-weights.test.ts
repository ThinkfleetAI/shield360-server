/**
 * @jest-environment node
 *
 * Feedback weights for story patterns: a pure function of the votes, bounded
 * both ways; a changed or withdrawn vote undoing exactly what it did; kept
 * per environment; and nothing but a story's feedback touching them.
 */
const { createAnalystDb } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { loadPatternWeights, PATTERN_WEIGHT, recordStoryFeedback, voteDelta, weightFor } from "@/lib/platform/analyst/stories/weights";

const story = (configId: string, pattern = "blind_agent") => ({
	kind: "story",
	organisationId: "org_a",
	databaseConfigId: configId,
	evidence: { story: { subjectType: "machine", pattern, timeline: [] } },
});

beforeEach(() => {
	mockHolder.db = createAnalystDb();
});

describe("the weight", () => {
	it("is one with no votes, moves multiplicatively, and stays within its bounds", () => {
		expect(weightFor(0, 0)).toBe(1);
		expect(weightFor(1, 0)).toBe(PATTERN_WEIGHT.up);
		expect(weightFor(0, 1)).toBe(PATTERN_WEIGHT.down);
		expect(weightFor(1, 1)).toBe(0.84);
		expect(weightFor(0, 50)).toBe(PATTERN_WEIGHT.min);
		expect(weightFor(50, 0)).toBe(PATTERN_WEIGHT.max);
		expect(weightFor(-3, -3)).toBe(1);
	});

	it("counts a vote change as the old vote taken back and the new one added", () => {
		expect(voteDelta(null, "noise")).toEqual({ useful: 0, noise: 1 });
		expect(voteDelta("noise", "useful")).toEqual({ useful: 1, noise: -1 });
		expect(voteDelta("useful", null)).toEqual({ useful: -1, noise: 0 });
		expect(voteDelta("useful", "useful")).toEqual({ useful: 0, noise: 0 });
		expect(voteDelta("bogus", "also-bogus")).toEqual({ useful: 0, noise: 0 });
	});
});

describe("recording feedback", () => {
	it("keeps each environment's weights apart, and floors a much-dismissed pattern", async () => {
		for (let i = 0; i < 6; i += 1) await recordStoryFeedback({ feedback: null }, { ...story("cfg_a"), feedback: "noise" });
		await recordStoryFeedback({ feedback: null }, { ...story("cfg_b"), feedback: "useful" });
		expect((await loadPatternWeights("cfg_a")).get("blind_agent")).toBe(PATTERN_WEIGHT.min);
		expect((await loadPatternWeights("cfg_b")).get("blind_agent")).toBe(PATTERN_WEIGHT.up);
		expect((await loadPatternWeights("cfg_c")).size).toBe(0);
	});

	it("ignores findings that are not stories, stories it cannot read, and unchanged votes", async () => {
		await recordStoryFeedback({ feedback: null }, { ...story("cfg_a"), kind: "auditor", feedback: "noise" });
		await recordStoryFeedback({ feedback: null }, { ...story("cfg_a"), evidence: {}, feedback: "noise" });
		await recordStoryFeedback({ feedback: "noise" }, { ...story("cfg_a"), feedback: "noise" });
		expect(mockHolder.db.analystPatternWeight.rows).toHaveLength(0);
	});

	it("never throws: feedback is saved whatever happens to the weight", async () => {
		mockHolder.db.analystPatternWeight.upsert.mockRejectedValueOnce(new Error("db down"));
		await expect(recordStoryFeedback({ feedback: null }, { ...story("cfg_a"), feedback: "useful" })).resolves.toBeUndefined();
	});
});
