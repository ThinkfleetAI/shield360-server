/**
 * @jest-environment node
 *
 * SHIELD: client type — AI Defense's split reads only the environment's own Defend events, bounded to the window.
 */
const mockGroupBy = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { defendEvent: { groupBy: (...a: unknown[]) => mockGroupBy(...a) } } }));
import { readClientTypes } from "@/lib/security/defend/client-types";

it("sums events per client type, unknown ones as unclassified", async () => {
	mockGroupBy.mockResolvedValue([
		{ clientType: "suspected_ai_agent", _sum: { count: 7 } },
		{ clientType: "unverified_automation", _sum: { count: 3 } },
		{ clientType: "", _sum: { count: 2 } },
	]);
	const window = { start: new Date("2026-11-20T10:00:00Z"), end: new Date("2026-11-20T11:00:00Z") };
	const out = await readClientTypes({ databaseConfigId: "cfg-1", projectId: "p", organisationId: "o" }, window);
	expect(out).toEqual({ human: 0, verified_agent: 0, unverified_automation: 3, suspected_ai_agent: 7, unclassified: 2 });
	expect(mockGroupBy).toHaveBeenCalledWith(expect.objectContaining({ where: { databaseConfigId: "cfg-1", occurredAt: { gte: window.start, lte: window.end } } }));
});
