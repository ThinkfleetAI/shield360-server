/**
 * @jest-environment node
 *
 * Policy tuning: each rule fires at its threshold and not below it, leaves
 * alone what is working (a blocked kind), offers the options the channel
 * accepts, backtests a detection change from the rule's own preview, and
 * — through "Apply" — opens the right screen with exactly the change laid
 * over what that screen holds, never more.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(async () => ({ data: [] })),
	dataCollector: jest.fn(async () => ({ data: [] })),
	connectorDataCollector: jest.fn(async () => ({ data: [] })),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { DEFAULT_ENFORCEMENT_SETTINGS, effectiveSettings, sensitiveKey } from "@/lib/platform/collector/enforcement-settings";
import {
	dormantHits,
	noisyDetectionHits,
	POLICY_THRESHOLDS,
	proposeDetectionChange,
	sentAnywayHits,
	simulateAlerts,
	unapprovedModelHits,
	unprotectedHits,
	unusedApprovedHits,
} from "@/lib/platform/analyst/checks/policy";
import type { GuardStat, PolicyData } from "@/lib/platform/analyst/checks/policy-data";
import { Pseudonymiser } from "@/lib/platform/analyst/privacy";
import { applyHref, applyToApprovedList, applyToDetectionDraft, applyToOverrides, enforcementTab, suggestionRef } from "@/lib/platform/analyst/suggestions";
import type { DetectionDefinition, DetectionMatch } from "@/lib/platform/detections/types";

const settings = (extra: Record<string, string | boolean> = {}) => effectiveSettings({ ...DEFAULT_ENFORCEMENT_SETTINGS, ...extra });
const idle = { devices: 0, events: 0, responses: 0 };
const use = (over: Partial<PolicyData["use"]> = {}): PolicyData["use"] => ({ browser: { ...idle }, proxy: { ...idle }, coding_agents: { ...idle }, ...over });
const guard = (over: Partial<GuardStat>): GuardStat => ({ channel: "browser", kind: "email", warned: 0, sentAnyway: 0, blocked: 0, masked: 0, total: 0, people: 3, ...over });
const render = (hit: { render: (p: Pseudonymiser) => { title: string; summary: string } }) => hit.render(new Pseudonymiser(true));

describe("warnings mostly sent anyway", () => {
	const warnEmail = settings({ [sensitiveKey("all", "email")]: "warn" });

	it("suggests mask or block at the threshold: 20 warnings, 60% sent anyway", () => {
		const [hit] = sentAnywayHits({ settings: warnEmail, use: use(), guards: [guard({ warned: 8, sentAnyway: 12, total: 20 })] });
		expect(hit.suggestion?.options.map((o) => o.id)).toEqual(["mask", "block"]);
		expect(hit.suggestion?.options[0].change).toEqual({ target: "enforcement", set: { "sensitive.browser.email": "mask" } });
		expect(render(hit).title).toContain("60%");
		expect(hit.counts).toEqual(expect.arrayContaining([{ label: "Sent anyway", value: 12 }]));
	});

	it("does not fire below either bound", () => {
		expect(sentAnywayHits({ settings: warnEmail, use: use(), guards: [guard({ warned: 8, sentAnyway: 11, total: 19 })] })).toHaveLength(0);
		expect(sentAnywayHits({ settings: warnEmail, use: use(), guards: [guard({ warned: 41, sentAnyway: 59, total: 100 })] })).toHaveLength(0);
		expect(POLICY_THRESHOLDS.sentAnywayMinWarnings).toBe(20);
	});

	it("leaves a blocked kind alone: people retrying without the value is the block working", () => {
		const blocked = settings({ [sensitiveKey("all", "email")]: "block" });
		expect(sentAnywayHits({ settings: blocked, use: use(), guards: [guard({ blocked: 200, warned: 0, sentAnyway: 0, total: 200 })] })).toHaveLength(0);
		// Even with old warn events in the window, a kind no longer warned is not suggested.
		expect(sentAnywayHits({ settings: blocked, use: use(), guards: [guard({ warned: 5, sentAnyway: 40, total: 45 })] })).toHaveLength(0);
	});

	it("offers only block for coding agents, which cannot mask", () => {
		const s = settings({ [sensitiveKey("coding_agents", "api_key")]: "warn" });
		const [hit] = sentAnywayHits({ settings: s, use: use(), guards: [guard({ channel: "coding_agents", kind: "api_key", warned: 0, sentAnyway: 30, total: 30 })] });
		expect(hit.suggestion?.options.map((o) => o.id)).toEqual(["block"]);
	});
});

describe("dormant warnings", () => {
	const s = settings({ [sensitiveKey("browser", "iban")]: "warn" });

	it("notes a kind set to warn that never fired on a channel in use, at low severity, with nothing to apply", () => {
		const [hit] = dormantHits({ settings: s, use: use({ browser: { devices: 4, events: 0, responses: 0 } }), guards: [] });
		expect(hit).toMatchObject({ severity: "info", subjectKey: "dormant|browser" });
		expect(hit.suggestion).toBeUndefined();
		expect(render(hit).summary).toContain("IBAN");
	});

	it("says nothing for an idle channel, a kind that fired, or a warning that is only the channel's default", () => {
		expect(dormantHits({ settings: s, use: use(), guards: [] })).toHaveLength(0);
		expect(dormantHits({ settings: s, use: use({ browser: { devices: 4, events: 1, responses: 0 } }), guards: [guard({ kind: "iban", warned: 1, total: 1 })] })).toHaveLength(0);
		const byDefault = settings({ [sensitiveKey("browser", "default")]: "warn" });
		expect(dormantHits({ settings: byDefault, use: use({ browser: { devices: 4, events: 0, responses: 0 } }), guards: [] })).toHaveLength(0);
	});
});

describe("a channel in use with protection off", () => {
	it("suggests turning on warnings for coding agents in use with everything off", () => {
		const [hit] = unprotectedHits({ settings: settings(), use: use({ coding_agents: { devices: 0, events: 0, responses: 120 } }), guards: [] });
		expect(hit.suggestion?.options).toEqual([{ id: "warn", change: { target: "enforcement", set: { "sensitive.coding_agents.default": "warn" } } }]);
	});

	it("does not fire for a channel not in use, or one where any kind is on", () => {
		expect(unprotectedHits({ settings: settings(), use: use(), guards: [] })).toHaveLength(0);
		const one = settings({ [sensitiveKey("all", "api_key")]: "block" });
		expect(unprotectedHits({ settings: one, use: use({ browser: { devices: 2, events: 0, responses: 0 } }), guards: [] })).toHaveLength(0);
	});
});

describe("a model used daily outside the approved list", () => {
	const policy = { enabled: true, providers: ["anthropic"], models: [] as string[] };
	const row = { vendor: "openai", model: "gpt-4o", tool: "codex", days: 25, recentDays: 10, responses: 900, people: 4 };

	it("offers both approving it and blocking what is not approved, while the mode is off or warn", () => {
		for (const mode of ["off", "warn"]) {
			const [hit] = unapprovedModelHits({ policy, mode, models: [row] });
			expect(hit.suggestion?.options).toEqual([
				{ id: "approve", change: { target: "approved_models", addProviders: ["openai"], addModels: [], removeProviders: [], removeModels: [] } },
				{ id: "block", change: { target: "enforcement", set: { approvedModelsMode: "block" } } },
			]);
		}
	});

	it("lists the model too when the list names models", () => {
		const [hit] = unapprovedModelHits({ policy: { ...policy, providers: ["openai"], models: ["gpt-4o-mini"] }, mode: "warn", models: [row] });
		expect(hit.suggestion?.options[0].change).toMatchObject({ addProviders: [], addModels: ["gpt-4o"] });
	});

	it("does not fire below ten days in the fortnight, when blocking already, with the list off, or for an approved model", () => {
		expect(unapprovedModelHits({ policy, mode: "warn", models: [{ ...row, recentDays: 9 }] })).toHaveLength(0);
		expect(unapprovedModelHits({ policy, mode: "block", models: [row] })).toHaveLength(0);
		expect(unapprovedModelHits({ policy: { ...policy, enabled: false }, mode: "warn", models: [row] })).toHaveLength(0);
		expect(unapprovedModelHits({ policy: { ...policy, providers: ["openai"] }, mode: "warn", models: [row] })).toHaveLength(0);
	});
});

describe("approved entries nobody uses", () => {
	const policy = { enabled: true, providers: ["anthropic", "mistral"], models: ["claude-*", "codestral-*"] };

	it("suggests removing the providers and model patterns unused in 90 days", () => {
		const [hit] = unusedApprovedHits({ policy, used: { vendors: ["anthropic"], models: ["claude-sonnet-4-5"] } });
		expect(hit.suggestion?.options[0]).toEqual({
			id: "prune",
			change: { target: "approved_models", addProviders: [], addModels: [], removeProviders: ["mistral"], removeModels: ["codestral-*"] },
		});
	});

	it("says nothing when everything is used, nothing was reported at all, or the list is off; never empties the providers", () => {
		expect(unusedApprovedHits({ policy, used: { vendors: ["anthropic", "mistral"], models: ["claude-x", "codestral-2501"] } })).toHaveLength(0);
		expect(unusedApprovedHits({ policy, used: { vendors: [], models: [] } })).toHaveLength(0);
		expect(unusedApprovedHits({ policy: { ...policy, enabled: false }, used: { vendors: ["openai"], models: ["gpt-4o"] } })).toHaveLength(0);
		const [hit] = unusedApprovedHits({ policy, used: { vendors: ["openai"], models: ["claude-x"] } });
		expect(hit.suggestion?.options[0].change).toMatchObject({ removeProviders: [], removeModels: ["codestral-*"] });
	});
});

describe("noisy detection rules", () => {
	const threshold: DetectionDefinition = {
		kind: "threshold",
		signal: "guard_decisions",
		filters: [],
		aggregate: { fn: "count" },
		groupBy: "person",
		comparator: "gt",
		value: 5,
		windowMinutes: 60,
	};
	const hour = 3_600_000;
	const match = (group: string, value: number, i: number): DetectionMatch => ({
		groupKey: group,
		parts: [],
		value,
		count: value,
		firstAt: null,
		lastAt: new Date(Date.UTC(2026, 8, 1) + i * hour).toISOString(),
		windowStart: "",
		windowEnd: new Date(Date.UTC(2026, 8, 1) + i * hour).toISOString(),
	});
	const matches = Array.from({ length: 10 }, (_, i) => match(i % 2 ? "a" : "b", 6 + i, i * 2));

	it("replays alerts with the cooldown applied per group", () => {
		expect(simulateAlerts(matches, 60)).toBe(10);
		expect(simulateAlerts(matches, 24 * 60)).toBe(2);
	});

	it("raises a threshold to the median matched value, and the backtest counts only what still matches", () => {
		const proposal = proposeDetectionChange(threshold, 60, matches);
		expect(proposal?.threshold).toBe(11);
		expect(proposal?.after.every((m) => m.value > 11)).toBe(true);
	});

	it("lengthens the cooldown for a kind with no threshold", () => {
		const firstSeen = { kind: "first_seen", signal: "usage", filters: [], field: "model", groupBy: null, lookbackDays: 30, windowMinutes: 60 } as DetectionDefinition;
		expect(proposeDetectionChange(firstSeen, 60, matches)).toMatchObject({ cooldownMinutes: 240 });
	});

	it("fires for three noise votes outnumbering useful two to one, or ninety alerts, with the backtest; not for two votes", () => {
		const rule = { id: "rule_1", name: "Too many emails", definition: threshold, cooldownMinutes: 60, alerts: 10, noise: 3, useful: 1, matches };
		const [hit] = noisyDetectionHits({ rules: [rule] });
		expect(hit.suggestion?.options[0]).toMatchObject({ id: "raise_threshold", change: { target: "detection_rule", ruleId: "rule_1", threshold: 11 }, backtest: { days: 30, before: 10 } });
		expect(hit.suggestion!.options[0].backtest!.after).toBeLessThan(10);
		expect(render(hit).summary).toContain("Backtest");
		expect(noisyDetectionHits({ rules: [{ ...rule, noise: 2 }] })).toHaveLength(0);
		expect(noisyDetectionHits({ rules: [{ ...rule, noise: 0, useful: 0, alerts: 90 }] })).toHaveLength(1);
		expect(noisyDetectionHits({ rules: [{ ...rule, noise: 3, useful: 2 }] })).toHaveLength(0);
		// No preview, no backtest, no suggestion.
		expect(noisyDetectionHits({ rules: [{ ...rule, matches: null }] })).toHaveLength(0);
	});
});

describe("Apply", () => {
	it("opens the screen that makes each kind of change, with the finding and option to fill it in", () => {
		expect(applyHref("f_1", { id: "mask", change: { target: "enforcement", set: { "sensitive.browser.email": "mask" } } })).toBe(
			"/compliance/policies?tab=sensitive-data&suggestion=f_1&option=mask"
		);
		expect(applyHref("f_1", { id: "block", change: { target: "enforcement", set: { approvedModelsMode: "block" } } })).toBe(
			"/compliance/policies?tab=ai-tools&suggestion=f_1&option=block"
		);
		expect(enforcementTab({ "sensitive.coding_agents.default": "warn" })).toBe("coding-agents");
		expect(applyHref("f_1", { id: "prune", change: { target: "approved_models", addProviders: [], addModels: [], removeProviders: ["x"], removeModels: [] } })).toBe(
			"/settings/collection?tab=models&suggestion=f_1&option=prune"
		);
		expect(applyHref("f_1", { id: "raise_cooldown", change: { target: "detection_rule", ruleId: "rule_1", cooldownMinutes: 240 } })).toBe(
			"/rule-engine/detections/rule_1?suggestion=f_1&option=raise_cooldown"
		);
	});

	it("reads only well-formed references from the address", () => {
		const params = (q: string) => new URLSearchParams(q);
		expect(suggestionRef(params("suggestion=f_1&option=mask"))).toEqual({ findingId: "f_1", optionId: "mask" });
		expect(suggestionRef(params("suggestion=../x&option=mask"))).toBeNull();
		expect(suggestionRef(params("suggestion=f_1&option=DROP"))).toBeNull();
		expect(suggestionRef(params("suggestion=f_1"))).toBeNull();
	});

	it("lays exactly the change over what the screen holds, and nothing else", () => {
		expect(applyToOverrides({ "sensitive.proxy.email": "warn", injectionMode: "block" }, { target: "enforcement", set: { "sensitive.browser.email": "mask" } })).toEqual({
			"sensitive.proxy.email": "warn",
			injectionMode: "block",
			"sensitive.browser.email": "mask",
		});
		expect(
			applyToApprovedList({ enabled: true, providers: ["anthropic", "mistral"], models: ["claude-*"] }, { target: "approved_models", addProviders: ["openai"], addModels: [], removeProviders: ["Mistral"], removeModels: [] })
		).toEqual({ enabled: true, providers: ["anthropic", "openai"], models: ["claude-*"] });
		const draft = { name: "r", definition: { kind: "threshold", value: 5, comparator: "gt" }, cooldownMinutes: 60 };
		expect(applyToDetectionDraft(draft, { target: "detection_rule", ruleId: "r", threshold: 11 })).toEqual({ name: "r", definition: { kind: "threshold", value: 11, comparator: "gt" }, cooldownMinutes: 60 });
		const baseline = { definition: { kind: "baseline", threshold: 3 }, cooldownMinutes: 60 };
		expect(applyToDetectionDraft(baseline, { target: "detection_rule", ruleId: "r", threshold: 4.5, cooldownMinutes: 240 })).toEqual({ definition: { kind: "baseline", threshold: 4.5 }, cooldownMinutes: 240 });
	});
});
