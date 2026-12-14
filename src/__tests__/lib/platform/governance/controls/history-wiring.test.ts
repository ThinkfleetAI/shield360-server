/**
 * @jest-environment node
 *
 * SHIELD: what ties the control status history into Shield360: the daily
 * job's registration (UTC schedule, script, route), the route's place among
 * the cron-only routes, startup installing it, and the migration's order.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));

import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { CRON_JOB_ROUTES } from "@/constants/route";
import {
	CONTROL_HISTORY_CRON_ID,
	CONTROL_HISTORY_DEFAULT_SCHEDULE,
	CONTROL_HISTORY_ROUTE,
	restoreControlHistoryCron,
} from "@/lib/platform/governance/controls/history-cron";
import { nextRunAfter } from "@/lib/scheduler/schedule";

const CLIENT = join(__dirname, "../../../../../..");

describe("daily job", () => {
	it("registers once a day, after the UTC day has ended, posting to the cron-only route", async () => {
		delete process.env.CONTROL_HISTORY_SCHEDULE;
		await restoreControlHistoryCron("http://localhost:3000");
		expect(upsertJob).toHaveBeenCalledWith(
			expect.objectContaining({
				id: CONTROL_HISTORY_CRON_ID,
				schedule: CONTROL_HISTORY_DEFAULT_SCHEDULE,
				envVars: { API_URL: "http://localhost:3000", CRON_ID: CONTROL_HISTORY_CRON_ID },
				scriptPath: expect.stringMatching(/scripts\/governance\/control-history\.js$/),
			})
		);
		const next = nextRunAfter(CONTROL_HISTORY_DEFAULT_SCHEDULE, new Date("2026-10-09T12:00:00.000Z"));
		expect(next.toISOString()).toBe("2026-10-10T00:35:00.000Z");
	});

	it("has a script that posts to the route with the cron secret", () => {
		const script = readFileSync(join(CLIENT, "scripts/governance/control-history.js"), "utf8");
		expect(script).toContain(CONTROL_HISTORY_ROUTE);
		expect(script).toContain("X-CRON-JOB");
		expect(CRON_JOB_ROUTES).toContain(CONTROL_HISTORY_ROUTE);
	});

	it("is installed at startup", () => {
		expect(readFileSync(join(CLIENT, "src/lib/startup/node.ts"), "utf8")).toContain("restoreControlHistoryCron");
	});

	it("has its migration after the Statement of Applicability's", () => {
		const migrations = readdirSync(join(CLIENT, "prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort();
		expect(migrations.indexOf("20261011090000_control_status_snapshot")).toBeGreaterThan(migrations.indexOf("20261010090000_control_applicability"));
	});
});
