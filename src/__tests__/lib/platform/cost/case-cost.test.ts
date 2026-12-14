/**
 * @jest-environment node
 *
 * SHIELD: cost behind everything — a page of cases priced from their attack
 * stories in one query, the caller's environment only, no story no figure.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { readCaseCosts } from "@/lib/platform/cost/case-cost";

const NOW = new Date("2026-11-17T12:00:00Z");
const story = (ai: number, compute: number | null, start: string, end: string) => ({ totals: { aiUsd: ai, aiTokens: 1, computeUsd: compute, serverMs: 1 }, window: { start, end } });

it("reads every case on the page in one query and keeps the stories' own windows", async () => {
	const stories = jest.fn(async () => [
		{ caseId: "case_one_01", story: story(0.5, 0.25, "2026-11-17T08:00:00Z", "2026-11-17T10:00:00Z") },
		{ caseId: "case_two_02", story: story(0, null, "2026-11-17T09:00:00Z", "2026-11-17T11:00:00Z") },
		{ caseId: "case_elsewhere", story: story(9, 9, "2026-11-17T09:00:00Z", "2026-11-17T11:00:00Z") },
	]);
	const out = await readCaseCosts("cfg_a", ["case_one_01", "case_two_02", "case_none_03"], { stories }, NOW);
	expect(stories).toHaveBeenCalledTimes(1);
	expect(stories).toHaveBeenCalledWith("cfg_a", ["case_one_01", "case_two_02", "case_none_03"]);
	expect(out.costs.case_one_01).toMatchObject({ amount: 0.75, label: "estimated", window: { start: "2026-11-17T08:00:00Z", end: "2026-11-17T10:00:00Z" } });
	// A story that priced nothing, a case with no story, and a row not asked for: no figure.
	expect(Object.keys(out.costs)).toEqual(["case_one_01"]);
	expect(out.window).toEqual({ start: "2026-11-17T08:00:00.000Z", end: "2026-11-17T10:00:00.000Z" });
});

it("a failed read is a partial answer, not a broken list", async () => {
	const out = await readCaseCosts("cfg_a", ["case_one_01"], { stories: jest.fn(async () => Promise.reject(new Error("db"))) }, NOW);
	expect(out.partial).toEqual(["stories"]);
	expect(out.costs).toEqual({});
});
