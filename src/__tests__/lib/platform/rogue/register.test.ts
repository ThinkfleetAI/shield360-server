jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { agentRogueScore: { findMany: jest.fn(async () => [{ agentId: "a1", score: 82, level: "HIGH" }]) }, agentContainment: { count: jest.fn(async () => 2) } } }));

import { aiDefenseProviders, resetAiDefenseProviders } from "@/lib/platform/ai-defense/providers";

describe("rogue provider registration", () => {
	it("registers the rogue provider with the command center on import", async () => {
		resetAiDefenseProviders();
		expect(aiDefenseProviders().rogue.available).toBe(false);
		await import("@/lib/platform/rogue/register");
		const rogue = aiDefenseProviders().rogue;
		expect(rogue.available).toBe(true);
		const scope = { databaseConfigId: "db1", projectId: "p1", organisationId: "o1" };
		expect((await rogue.scores(scope, ["a1"])).get("a1")).toEqual({ score: 82, level: "HIGH" });
		expect(await rogue.contained(scope)).toBe(2);
	});
});
