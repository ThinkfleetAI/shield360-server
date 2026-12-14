/**
 * @jest-environment node
 *
 * The budgets job is registered like the other scheduled jobs, against a
 * cron-only route, and its script posts only there, with the cron secret.
 * Home's Cost card counts budgets over or forecast to exceed as needing attention.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));

import { readFileSync } from "fs";
import { join } from "path";
import { BUDGETS_CRON_ID, BUDGETS_CRON_ROUTE, restoreBudgetsCron } from "@/lib/budgets/cron";
import { CRON_JOB_ROUTES } from "@/constants/route";
import { ATTENTION_RULES } from "@/lib/platform/home/overview-rules";

describe("the budgets job", () => {
	it("registers hourly against a cron-only route, idempotently", async () => {
		await restoreBudgetsCron("http://localhost:3000");
		await restoreBudgetsCron("http://localhost:3000");
		expect(CRON_JOB_ROUTES).toContain(BUDGETS_CRON_ROUTE);
		expect(upsertJob).toHaveBeenCalledWith(
			expect.objectContaining({
				id: BUDGETS_CRON_ID,
				schedule: "17 * * * *",
				envVars: { API_URL: "http://localhost:3000", CRON_ID: BUDGETS_CRON_ID },
				scriptPath: expect.stringMatching(/scripts\/budgets\/tick\.js$/),
			})
		);
		expect(new Set(upsertJob.mock.calls.map((c: unknown[]) => (c[0] as { id: string }).id))).toEqual(new Set([BUDGETS_CRON_ID]));
	});

	it("the script posts only to the budgets route, with the cron secret", () => {
		const script = readFileSync(join(__dirname, "../../../../scripts/budgets/tick.js"), "utf8");
		expect(script).toContain("/api/budgets/cron");
		expect(script).toContain('"X-CRON-JOB": process.env.CRON_JOB_SECRET');
		expect(script).toContain('redirect: "manual"');
	});
});

describe("Home's Cost card", () => {
	const cost = { billed: 1, savings: 0, untracked: 0, shadowTools: 0, unpricedResponses: 0, unassignedSeatCost: 0 };
	it("flags budgets over or forecast to exceed, linking to the Budgets tab", () => {
		expect(ATTENTION_RULES.cost({ ...cost, budgets: { total: 5, atRisk: 2, over: 1 } })).toEqual([
			{ key: "budgets_at_risk", count: 3, href: "/costs?tab=budgets" },
		]);
	});

	it("says nothing when all are on track, none exist, or the caller cannot read budgets", () => {
		expect(ATTENTION_RULES.cost({ ...cost, budgets: { total: 5, atRisk: 0, over: 0 } })).toEqual([]);
		expect(ATTENTION_RULES.cost({ ...cost, budgets: null })).toEqual([]);
		expect(ATTENTION_RULES.cost(cost)).toEqual([]);
	});
});
