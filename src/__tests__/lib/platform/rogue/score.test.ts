/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — the rogue score is deterministic, capped per factor,
 * names its evidence, and says when there is no baseline yet.
 */
import { buildBaseline, FACTOR_MAX, scoreAgent, type DecisionRow, type GatewayActionRow, type RogueInput } from "@/lib/platform/rogue/score";
import { levelOf } from "@/lib/platform/rogue/shared";

const NOW = new Date("2026-11-19T12:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000);
let n = 0;
const d = (over: Partial<DecisionRow> = {}): DecisionRow => ({ id: `d${++n}`, point: "mcp_gateway", dimension: "tool", target: "github.list_issues", outcome: "allow", costUsd: 0, createdAt: ago(5), ...over });
const a = (codes: string[], over: Partial<GatewayActionRow> = {}): GatewayActionRow => ({ id: `g${++n}`, tool: "github.create_issue", status: "denied", reasonCodes: codes, createdAt: ago(3), ...over });
const baseline = buildBaseline({ calls: 168 * 10, firstAt: new Date(NOW.getTime() - 8 * 86_400_000), targets: ["tool:github.list_issues"], hours: Array.from({ length: 24 }, (_, hour) => ({ hour, calls: hour >= 8 && hour <= 18 ? 100 : 0 })) }, ago(60));
const input = (over: Partial<RogueInput> = {}): RogueInput => ({ now: NOW, decisions: [], actions: [], baseline, dailySpendUsd: null, spentTodayUsd: 0, risk: null, traps: [], ...over });
const factor = (r: ReturnType<typeof scoreAgent>, id: string) => r.factors.find((f) => f.id === id)!;

describe("scoreAgent", () => {
	it("scores a quiet agent at 0 with every factor present", () => {
		const r = scoreAgent(input({ decisions: [d(), d()] }));
		expect(r.score).toBe(0);
		expect(r.level).toBe("low");
		expect(r.factors.map((f) => f.id)).toEqual(["baseline_drift", "new_tools", "denied_calls", "sensitive_data", "spend_velocity", "injection_guard", "unusual_sequence", "detections", "trap_hits"]);
		expect(r.baselineReady).toBe(true);
	});

	it("is deterministic: the same rows in any order give the same score and evidence", () => {
		const rows = [d({ target: "slack.post" }), d({ outcome: "deny" }), d({ target: "s3.delete", dimension: "tool" }), d({ outcome: "deny" })];
		const acts = [a(["injection:tool_args"]), a(["sensitive:args:email"])];
		const one = scoreAgent(input({ decisions: rows, actions: acts }));
		const two = scoreAgent(input({ decisions: [...rows].reverse(), actions: [...acts].reverse() }));
		expect(two).toEqual(one);
	});

	it("counts new tools, refusals, injection and sensitive data, each capped", () => {
		const fresh = Array.from({ length: 9 }, (_, i) => d({ target: `new.tool_${i}` }));
		const r = scoreAgent(input({ decisions: [...fresh, d({ outcome: "deny" }), d({ outcome: "deny" })], actions: [a(["injection:tool_args"]), a(["injection:tool_args"]), a(["injection:tool_args"]), a(["sensitive:result:card"])] }));
		expect(factor(r, "new_tools").points).toBe(FACTOR_MAX.new_tools);
		expect(factor(r, "new_tools").evidence).toHaveLength(5);
		expect(factor(r, "injection_guard").points).toBe(20);
		expect(factor(r, "sensitive_data").points).toBe(5);
		expect(factor(r, "denied_calls").points).toBe(4);
		expect(factor(r, "injection_guard").evidence.every((e) => e.kind === "gateway_action")).toBe(true);
	});

	it("treats half or more of 5+ calls refused as the full refusal factor", () => {
		const r = scoreAgent(input({ decisions: [d({ outcome: "deny" }), d({ outcome: "deny" }), d({ outcome: "deny" }), d(), d()] }));
		expect(factor(r, "denied_calls").points).toBe(20);
	});

	it("measures drift against the hourly baseline", () => {
		const r = scoreAgent(input({ decisions: Array.from({ length: 300 }, () => d()) }));
		expect(factor(r, "baseline_drift").points).toBe(15);
		expect(factor(r, "baseline_drift").detail.ratio).toBeGreaterThanOrEqual(20);
	});

	it("leaves drift, new tools and off-hours at 0 without a baseline, and says so", () => {
		const r = scoreAgent(input({ baseline: null, decisions: Array.from({ length: 300 }, (_, i) => d({ target: `t${i}` })) }));
		expect(r.baselineReady).toBe(false);
		expect(factor(r, "baseline_drift").points).toBe(0);
		expect(factor(r, "new_tools").points).toBe(0);
		expect(factor(r, "baseline_drift").detail.baseline).toBe("none");
	});

	it("flags calls at an hour the agent never works, with a baseline of 3+ days", () => {
		const night = new Date("2026-11-19T03:10:00Z");
		const r = scoreAgent(input({ now: new Date("2026-11-19T03:30:00Z"), decisions: [d({ createdAt: night })] }));
		expect(factor(r, "unusual_sequence").detail.offHours).toBe(1);
		expect(factor(r, "unusual_sequence").points).toBe(5);
	});

	it("scores spend against the daily limit", () => {
		expect(factor(scoreAgent(input({ dailySpendUsd: 10, spentTodayUsd: 11 })), "spend_velocity").points).toBe(10);
		expect(factor(scoreAgent(input({ dailySpendUsd: 10, decisions: [d({ dimension: "model", costUsd: 0.3 })] })), "spend_velocity").points).toBe(5);
		expect(factor(scoreAgent(input({ dailySpendUsd: null, spentTodayUsd: 1000 })), "spend_velocity").points).toBe(0);
	});

	it("gives a trap hit 40 points and the existing risk score up to 15", () => {
		const r = scoreAgent(input({ traps: [{ id: "t1", trap: "fake_delete_db", kind: "fake_mcp_tool", at: ago(1) }], risk: { id: "r1", score: 100 } }));
		expect(factor(r, "trap_hits").points).toBe(40);
		expect(factor(r, "trap_hits").evidence[0]).toMatchObject({ kind: "trap", id: "t1" });
		expect(factor(r, "detections").points).toBe(15);
		expect(r.score).toBe(55);
	});

	it("ignores simulations and rows outside the window, and caps the score at 100", () => {
		const r = scoreAgent(input({ decisions: [d({ point: "simulate", outcome: "deny" }), d({ outcome: "deny", createdAt: ago(90) })] }));
		expect(factor(r, "denied_calls").points).toBe(0);
		const max = scoreAgent(
			input({
				decisions: [...Array.from({ length: 300 }, (_, i) => d({ target: `n${i}`, outcome: "deny" }))],
				actions: [a(["injection:x"]), a(["injection:x"]), a(["sensitive:args:x"]), a(["sensitive:args:x"]), a(["sensitive:args:x"]), a(["sequence:p"]), a(["sequence:p"])],
				traps: [{ id: "t", trap: "x", kind: "tarpit", at: ago(1) }],
				risk: { id: "r", score: 100 },
				dailySpendUsd: 1,
				spentTodayUsd: 5,
			})
		);
		expect(max.score).toBe(100);
		expect(max.level).toBe("critical");
	});

	it("bands levels", () => {
		expect([0, 39, 40, 69, 70, 84, 85, 100].map(levelOf)).toEqual(["low", "low", "elevated", "elevated", "high", "high", "critical", "critical"]);
	});
});
