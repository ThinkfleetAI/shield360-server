/**
 * @jest-environment node
 *
 * SHIELD: release tracking — the release.regression rule: its parameters, and
 * one alert per application, release and metric, never repeated for the same
 * release, a later release raised afresh.
 */
const { createAlertsDb } = require("../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { evaluateRule, isDue } from "@/lib/alerts/rules/evaluate";
import type { MetricSources } from "@/lib/alerts/rules/metrics";
import { RULE_TYPE_DEFINITIONS, parseRuleInput, parseRuleParams } from "@/lib/alerts/rules/types";
import { alertKinds } from "@/lib/alerts/kinds";
import type { ReleaseRegression } from "@/lib/platform/releases/regressions";

const ORG = "org_a";
const NOW = new Date("2026-10-29T12:00:00Z");
let db: any;

const regression = (over: Partial<ReleaseRegression> = {}): ReleaseRegression => ({
	app: "checkout",
	release: "2.0.0",
	previousRelease: "1.9.0",
	metric: "p95_latency_ms",
	previous: 800,
	current: 1400,
	percent: 75,
	calls: 500,
	previousCalls: 600,
	...over,
});

function sources(found: () => ReleaseRegression[]): MetricSources {
	const none = jest.fn(async () => 0);
	return {
		spend: none,
		guardEvents: jest.fn(async () => ({ blocked: 0, redacted: 0 })),
		silentCollectors: none,
		inventory: jest.fn(async () => ({ tools: [], models: [] })),
		failedSignIns: none,
		gatewayDenied: none,
		evaluationFailures: none,
		releaseRegressions: jest.fn(async () => found()),
	};
}

function addRule(over: Record<string, unknown> = {}) {
	const rule = {
		id: "rule_r",
		organisationId: ORG,
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "Release regressions",
		type: "release_regression",
		params: { percent: 20, minCalls: 200, windowHours: 24, metrics: ["*"], app: "" },
		severity: "warning",
		enabled: true,
		channelIds: ["chn_a"],
		cooldownMinutes: 60,
		quietHours: null,
		lastEvaluatedAt: null,
		lastValue: null,
		lastError: null,
		lastNotifiedAt: null,
		state: {},
		createdAt: NOW,
		updatedAt: NOW,
		...over,
	};
	db.alertRule.rows.push(rule);
	return rule;
}
const ruleRow = () => db.alertRule.rows.find((r: any) => r.id === "rule_r");
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "A" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" });
	db.alertChannel.rows.push({ id: "chn_a", organisationId: ORG, type: "slack", enabled: true, config: {} });
});

describe("release_regression parameters", () => {
	it("is a scheduled rule raising release.regression, with defaults", () => {
		expect(RULE_TYPE_DEFINITIONS.release_regression).toMatchObject({ kind: "release.regression", cadence: "schedule" });
		expect(alertKinds().some((k) => k.kind === "release.regression")).toBe(true);
		expect(parseRuleParams("release_regression", {})).toEqual([null, { percent: 20, minCalls: 200, windowHours: 24, metrics: ["*"], app: "" }]);
	});

	it("refuses an unknown metric, too few calls, a window over a week and a bad percentage", () => {
		expect(parseRuleParams("release_regression", { metrics: ["cost_per_call", "nope"] })[0]).toBeTruthy();
		expect(parseRuleParams("release_regression", { minCalls: 1 })[0]).toBeTruthy();
		expect(parseRuleParams("release_regression", { windowHours: 24 * 8 })[0]).toBeTruthy();
		expect(parseRuleParams("release_regression", { percent: 0 })[0]).toBeTruthy();
		expect(parseRuleParams("release_regression", { app: "x".repeat(257) })[0]).toBeTruthy();
		expect(parseRuleParams("release_regression", { metrics: ["error_rate", "feedback_score"], app: " checkout " })).toEqual([
			null,
			{ percent: 20, minCalls: 200, windowHours: 24, metrics: ["error_rate", "feedback_score"], app: "checkout" },
		]);
	});

	it("takes no hysteresis: each finding is raised once", () => {
		const [err, input] = parseRuleInput({ name: "R", type: "release_regression", channelIds: [], fireAfter: 3 });
		expect(err).toBeNull();
		expect(input?.fireAfter).toBe(1);
	});
});

describe("release_regression alerts", () => {
	it("raises one alert per application, release and metric, and never again for the same release", async () => {
		addRule();
		let found = [regression(), regression({ metric: "error_rate", previous: 0.01, current: 0.05, percent: 400 })];
		const src = sources(() => found);
		expect(isDue(ruleRow(), NOW)).toBe(true);
		expect(await evaluateRule(ruleRow(), src, NOW)).toBe("fired");
		expect(db.alertEvent.rows).toHaveLength(2);
		const latency = db.alertEvent.rows.find((e: any) => e.attributes.metric === "p95_latency_ms");
		expect(latency).toMatchObject({ kind: "release.regression", link: "/releases?app=checkout&release=2.0.0" });
		expect(latency.title).toBe("checkout 2.0.0: p95 latency 1,400 ms, was 800 ms in 1.9.0");
		expect(db.alertDelivery.rows).toHaveLength(2);

		// Still regressed on the next reading: nothing new.
		expect(await evaluateRule(ruleRow(), src, minutes(15))).toBe("clear");
		expect(db.alertEvent.rows).toHaveLength(2);

		// A later release regressing the same metric is a new alert.
		found = [regression({ release: "2.1.0", previousRelease: "2.0.0" })];
		expect(await evaluateRule(ruleRow(), src, minutes(30))).toBe("fired");
		expect(db.alertEvent.rows).toHaveLength(3);
		expect(ruleRow().state.reported).toHaveLength(3);
	});

	it("reads the rule's own environment with its parameters", async () => {
		addRule({ params: { percent: 50, minCalls: 1000, windowHours: 6, metrics: ["error_rate"], app: "checkout" } });
		const src = sources(() => []);
		expect(await evaluateRule(ruleRow(), src, NOW)).toBe("clear");
		expect(src.releaseRegressions).toHaveBeenCalledWith("cfg_a", { percent: 50, minCalls: 1000, windowHours: 6, metrics: ["error_rate"], app: "checkout" }, NOW);
	});

	it("records a failure on the rule rather than throwing", async () => {
		addRule();
		const src = sources(() => {
			throw new Error("ClickHouse is down");
		});
		expect(await evaluateRule(ruleRow(), src, NOW)).toBe("error");
		expect(ruleRow().lastError).toBeTruthy();
	});
});
