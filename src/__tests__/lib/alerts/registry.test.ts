/**
 * @jest-environment node
 *
 * The pieces that tie alerting together: every rule raises a registered kind,
 * the jobs are registered on valid schedules against cron-only routes, and the
 * job script refuses any route but its own.
 */
const upsertJob = jest.fn(async () => undefined);
jest.mock("@/lib/scheduler/store", () => ({ upsertJob: (...args: unknown[]) => upsertJob(...(args as [])), deleteJob: jest.fn() }));

import { readFileSync } from "fs";
import { join } from "path";
import { ALERT_JOBS, restoreAlertsCron } from "@/lib/alerts/cron";
import { alertKind, alertKinds, dedupeWindowMinutesOf, KIND_PATTERN } from "@/lib/alerts/kinds";
import { RULE_TYPE_DEFINITIONS, RULE_TYPES } from "@/lib/alerts/rules/types";
import { CRON_JOB_ROUTES } from "@/constants/route";
import getMessage from "@/constants/messages";

describe("kinds", () => {
	it("registers the kind every metric rule raises, with a description and default severity", () => {
		for (const type of RULE_TYPES) {
			const kind = RULE_TYPE_DEFINITIONS[type].kind;
			if (type === "event") {
				expect(kind).toBeNull();
				continue;
			}
			expect([type, alertKind(kind!)?.source]).toEqual([type, "rule"]);
		}
		const kinds = alertKinds();
		expect(new Set(kinds.map((k) => k.kind)).size).toBe(kinds.length);
		for (const k of kinds) {
			expect([k.kind, KIND_PATTERN.test(k.kind)]).toEqual([k.kind, true]);
			expect(k.description.length).toBeGreaterThan(10);
			expect(k.dedupeWindowMinutes).toBeGreaterThan(0);
		}
	});

	it("includes the event kinds budgets, the inventory and prompt-injection detection will emit", () => {
		for (const kind of ["budget.threshold", "budget.exceeded", "inventory.new_asset", "prompt_injection.detected"]) {
			expect([kind, alertKind(kind)?.source]).toEqual([kind, "event"]);
		}
		expect(dedupeWindowMinutesOf("something.unregistered")).toBe(60);
	});

	it("has a label and help text for every rule type", () => {
		const m = getMessage();
		for (const type of RULE_TYPES) {
			expect([type, !!m.ALERTS_RULE_TYPE_LABELS[type], !!m.ALERTS_RULE_TYPE_HELP[type]]).toEqual([type, true, true]);
		}
	});
});

describe("jobs", () => {
	it("registers evaluate, deliver and retention against cron-only routes", async () => {
		await restoreAlertsCron("http://localhost:3000");
		expect(upsertJob).toHaveBeenCalledTimes(3);
		for (const job of ALERT_JOBS) {
			expect(CRON_JOB_ROUTES).toContain(job.route);
			expect(upsertJob).toHaveBeenCalledWith(
				expect.objectContaining({
					id: job.cronId,
					schedule: job.schedule(),
					envVars: { API_URL: "http://localhost:3000", CRON_ID: job.cronId, ALERTS_ROUTE: job.route },
					scriptPath: expect.stringMatching(/scripts\/alerts\/tick\.js$/),
				})
			);
		}
	});

	it("registering twice is harmless: the same jobs, upserted", async () => {
		await restoreAlertsCron("http://localhost:3000");
		await restoreAlertsCron("http://localhost:3000");
		const ids = upsertJob.mock.calls.map((c: unknown[]) => (c[0] as { id: string }).id);
		expect(new Set(ids).size).toBe(3);
	});

	it("the job script only ever posts to the alerts routes, with the cron secret", () => {
		const script = readFileSync(join(__dirname, "../../../../scripts/alerts/tick.js"), "utf8");
		for (const job of ALERT_JOBS) expect(script).toContain(job.route);
		expect(script).toMatch(/ROUTES\.has\(ROUTE\)/);
		expect(script).toContain('"X-CRON-JOB": process.env.CRON_JOB_SECRET');
		expect(script).toContain('redirect: "manual"');
	});
});
