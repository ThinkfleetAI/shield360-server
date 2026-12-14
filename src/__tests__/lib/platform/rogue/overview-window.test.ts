/**
 * SHIELD: AI Defense — "What automatic containment did" lists the chains a
 * response acted on over the same day the time-to-contain stat counts, not only
 * the hour "Needs attention" reads (the stat said 21 while the list was empty).
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { agentContainment: { findMany: jest.fn().mockResolvedValue([]) }, attackChain: { findMany: jest.fn().mockResolvedValue([{ timeToContainMs: 250 }]) } } }));
jest.mock("@/lib/platform/rogue/api", () => ({ signalGaps: jest.fn().mockResolvedValue([]), summarizeTtc: (xs: number[]) => ({ count: xs.length, medianMs: xs[0] ?? null, p95Ms: xs[0] ?? null }) }));
jest.mock("@/lib/platform/rogue/store", () => ({ getAiDefenseSettings: jest.fn().mockResolvedValue({ agentMode: "auto", chainMode: "auto" }), listContainments: jest.fn().mockResolvedValue([]), listScores: jest.fn().mockResolvedValue([]) }));
jest.mock("@/lib/platform/detections/contain-access", () => ({ mayContain: () => true }));
const listChains = jest.fn();
const listContainedChains = jest.fn();
jest.mock("@/lib/platform/rogue/chains/store", () => ({ listChains: (...a: unknown[]) => listChains(...a), listContainedChains: (...a: unknown[]) => listContainedChains(...a) }));

import { buildOverview } from "@/lib/platform/rogue/overview";

describe("AI Defense overview windows", () => {
	it("reads attention over an hour and contained chains over the stat's day", async () => {
		const now = new Date("2026-12-02T02:00:00Z");
		listChains.mockResolvedValue([]);
		listContainedChains.mockResolvedValue([{ id: "c1", responseActionId: "r1", responseOutcome: "blocked" }]);
		const out = await buildOverview({ organisationId: "o", projectId: "p", databaseConfigId: "d" } as never, { permissions: new Set(["*"]) }, now);
		expect((listChains.mock.calls[0][1] as Date).toISOString()).toBe("2026-12-02T01:00:00.000Z");
		expect((listContainedChains.mock.calls[0][1] as Date).toISOString()).toBe("2026-12-01T02:00:00.000Z");
		expect(out.chains).toEqual([]);
		expect(out.containedChains).toHaveLength(1);
		expect(out.timeToContain.count).toBe(1);
		expect(out.parts.chains).toBe(true);
	});

	it("marks the chains part unreadable when the contained list fails", async () => {
		listChains.mockResolvedValue([]);
		listContainedChains.mockRejectedValue(new Error("down"));
		const out = await buildOverview({ organisationId: "o", projectId: "p", databaseConfigId: "d" } as never, { permissions: new Set(["*"]) });
		expect(out.parts.chains).toBe(false);
		expect(out.gaps).toContain("chains_unreadable");
	});
});
