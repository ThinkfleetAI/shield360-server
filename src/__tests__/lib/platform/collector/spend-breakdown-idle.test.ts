/**
 * @jest-environment node
 */
// SHIELD: the person breakdown counts idle seat holders as rows of their own,
// and says how many, so "40 people" beside "39 computers" can be explained.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { breakdown } from "@/lib/platform/collector/spend-report";

const group = (user: string) => ({
	row: { user_name: user, tool: "claude-code", plan: "team" },
	label: user,
	responses: 2,
	tokens: 100,
	coverage: "subscription" as const,
	apiEquivalent: 1,
	unpriced: false,
	priceBasis: "exact" as const,
	overageEnabled: false,
	dataGaps: [],
	identitySource: "reported" as const,
});

describe("breakdown idle seat holders", () => {
	it("adds seat holders with no usage as rows and counts them", () => {
		const seats = new Map([
			["ana", 30],
			["bo", 30],
		]);
		const result = breakdown([group("ana")], seats, ["bo"]);
		expect(result.distinct).toBe(2);
		expect(result.idle).toBe(1);
		expect(result.rows.map((row) => row.key).sort()).toEqual(["ana", "bo"]);
	});

	it("does not count an idle holder who already has a row, and says nothing when no idle list is given", () => {
		const seats = new Map([["ana", 30]]);
		expect(breakdown([group("ana")], seats, ["ana"]).idle).toBe(0);
		expect(breakdown([group("ana")], seats).idle).toBeUndefined();
	});
});
