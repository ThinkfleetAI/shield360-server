/**
 * @jest-environment node
 *
 * SHIELD: marketplace metering — the hourly job is registered like every other
 * scheduled job, posting to the cron-only route; EDGE_METERING_SCHEDULE
 * changes it and "off" leaves it out.
 */
const updateCrontab = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/helpers/server/cron", () => ({ __esModule: true, default: class { updateCrontab = (...a: unknown[]) => updateCrontab(...a); } }));

import { CRON_JOB_ROUTES } from "@/constants/route";
import { EDGE_METERING_CRON_ROUTE, EDGE_METERING_DEFAULT_SCHEDULE, restoreEdgeMeteringCron } from "@/lib/platform/edge/metering-cron";

beforeEach(() => updateCrontab.mockClear());

it("runs hourly by default, posting to a cron-only route", async () => {
	expect(EDGE_METERING_DEFAULT_SCHEDULE).toBe("7 * * * *");
	expect(await restoreEdgeMeteringCron("http://app", {})).toBe(true);
	expect(updateCrontab).toHaveBeenCalledWith(expect.objectContaining({ cronId: "shield360-edge-metering", cronSchedule: "7 * * * *", cronEnvVars: { API_URL: "http://app", CRON_ID: "shield360-edge-metering" } }));
	expect((updateCrontab.mock.calls[0][0] as { cronScriptPath: string }).cronScriptPath).toMatch(/scripts\/edge\/metering-tick\.js$/);
	expect(CRON_JOB_ROUTES).toContain(EDGE_METERING_CRON_ROUTE);
});

it("takes its schedule from the environment, and off turns it off", async () => {
	await restoreEdgeMeteringCron("http://app", { EDGE_METERING_SCHEDULE: "*/30 * * * *" });
	expect(updateCrontab).toHaveBeenLastCalledWith(expect.objectContaining({ cronSchedule: "*/30 * * * *" }));
	updateCrontab.mockClear();
	expect(await restoreEdgeMeteringCron("http://app", { EDGE_METERING_SCHEDULE: "off" })).toBe(false);
	expect(updateCrontab).not.toHaveBeenCalled();
});
