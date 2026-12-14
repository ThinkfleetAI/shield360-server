/**
 * @jest-environment node
 *
 * SHIELD: AI Defense — plain sentences with one next action, severity order,
 * repeats grouped, settings checks, and who may raise containment's power.
 */
import { attentionItems } from "@/lib/platform/rogue/attention";
import { chainSentence, nextActionForChain, nextActionForScore, scoreSentence } from "@/lib/platform/rogue/explain";
import { AID_DEFAULTS, parseAiDefenseSettings, raisesAgentPower, type AttackChainView, type RogueFactor, type RogueScoreView } from "@/lib/platform/rogue/shared";
import { summarizeTtc } from "@/lib/platform/rogue/api";

const f = (id: RogueFactor["id"], points: number, detail: RogueFactor["detail"] = {}): RogueFactor => ({ id, points, max: 20, detail, evidence: [] });
const score = (over: Partial<RogueScoreView>): RogueScoreView => ({ agentId: "a1", agentName: "billing-bot", score: 82, level: "high", factors: [], windowStart: "", computedAt: "", baselineReady: true, ...over });
const chain = (over: Partial<AttackChainView>): AttackChainView => ({
	id: "c1",
	actorKind: "client_ip",
	actor: "203.0.113.7",
	stage: "exploitation",
	stages: ["recon", "probing", "exploitation"],
	pace: "machine",
	breadth: 140,
	mutation: 12,
	likelihood: 0.92,
	confirmed: true,
	fastPath: null,
	reasons: [],
	evidence: [],
	firstSeen: "",
	lastSeen: "",
	responseActionId: null,
	responseOutcome: null,
	timeToContainMs: null,
	...over,
});

describe("sentences", () => {
	it("explains a score with its strongest factors", () => {
		const s = scoreSentence(score({ factors: [f("new_tools", 9, { count: 3 }), f("baseline_drift", 15, { ratio: 6 }), f("denied_calls", 0)] }));
		expect(s).toBe("Agent billing-bot: score 82 (high). It made 6× its usual calls this hour and used 3 tools, data sets or destinations it never used before.");
	});
	it("explains a chain", () => {
		expect(chainSentence(chain({ reasons: [{ code: "rasp_reached_app", value: 2 }] }))).toBe(
			"203.0.113.7 reached exploitation at machine speed: 140 paths, 12 attack variants and 2 attacks that reached the app's code. Likely an autonomous attacker (92%)."
		);
		expect(chainSentence(chain({ fastPath: "trap_hit", breadth: 0, mutation: 0, likelihood: 0.4 }))).toMatch(/Possibly an autonomous attacker \(40%\); acted on at once because it touched a trap\./);
	});
});

describe("one next action", () => {
	it("for scores", () => {
		expect(nextActionForScore(score({ score: 90 }), 80, null)).toBe("contain");
		expect(nextActionForScore(score({ score: 90 }), 80, "pending_approval")).toBe("approve");
		expect(nextActionForScore(score({ score: 90 }), 80, "contained")).toBe("release");
		expect(nextActionForScore(score({ score: 50, factors: [f("new_tools", 15), f("baseline_drift", 15)] }), 80, null)).toBe("mark_normal");
		expect(nextActionForScore(score({ score: 50, factors: [f("injection_guard", 20), f("new_tools", 15)] }), 80, null)).toBe("review");
		expect(nextActionForScore(score({ score: 10 }), 80, null)).toBe("none");
	});
	it("for chains", () => {
		expect(nextActionForChain(chain({}), null)).toBe("contain");
		expect(nextActionForChain(chain({}), "pending_approval")).toBe("approve");
		expect(nextActionForChain(chain({}), "blocked")).toBe("release");
		expect(nextActionForChain(chain({}), "undone")).toBe("review");
		expect(nextActionForChain(chain({ confirmed: false, likelihood: 0.2 }), null)).toBe("none");
	});
});

describe("attention list", () => {
	it("orders by severity and groups clients of one network at one stage", () => {
		const items = attentionItems({
			settings: { ...AID_DEFAULTS, exemptAgentIds: [], updatedAt: null, updatedByUserId: null },
			containments: [],
			scores: [score({ agentId: "low", score: 45, factors: [f("injection_guard", 20)] }), score({ agentId: "hot", score: 95 }), score({ agentId: "quiet", score: 5 })],
			chains: [chain({ id: "x1", actor: "203.0.113.7", likelihood: 0.9 }), chain({ id: "x2", actor: "203.0.113.8", likelihood: 0.95 }), chain({ id: "x3", actor: "198.51.100.1", likelihood: 0.6, confirmed: false })],
		});
		expect(items.map((i) => i.key)).toEqual(["c:x2", "a:hot", "c:x3", "a:low"]);
		const grouped = items[0];
		expect(grouped.kind === "chain" && grouped.more).toBe(1);
		expect(grouped.kind === "chain" && grouped.group).toBe("203.0.113.0/24");
	});
});

describe("settings", () => {
	it("defaults to monitor and checks every field", () => {
		expect(AID_DEFAULTS.agentMode).toBe("monitor");
		expect(AID_DEFAULTS.chainMode).toBe("monitor");
		expect(parseAiDefenseSettings({ agentMode: "auto" })).toMatchObject({ ok: true, settings: { agentMode: "auto", agentThreshold: 80 } });
		for (const [field, value] of [
			["agentMode", "yolo"],
			["agentThreshold", 5],
			["agentThreshold", 80.5],
			["chainThreshold", 0.2],
			["chainAction", "nuke"],
			["chainTtlMinutes", 0],
			["maxActionsPerRun", 50],
			["exemptAgentIds", ["ok", "not ok!"]],
			["agentKill", "yes"],
		] as [string, unknown][]) {
			expect(parseAiDefenseSettings({ [field]: value })).toEqual({ ok: false, field });
		}
		expect(parseAiDefenseSettings([])).toEqual({ ok: false, field: "body" });
	});
	it("knows which changes give automatic agent containment more power", () => {
		const base = { ...AID_DEFAULTS, exemptAgentIds: ["a"] };
		expect(raisesAgentPower(base, { ...base, agentMode: "auto" })).toBe(true);
		expect(raisesAgentPower({ ...base, agentMode: "auto" }, { ...base, agentMode: "auto", agentThreshold: 60 })).toBe(true);
		expect(raisesAgentPower({ ...base, agentMode: "auto" }, { ...base, agentMode: "auto", agentKill: true })).toBe(true);
		expect(raisesAgentPower({ ...base, agentMode: "auto" }, { ...base, agentMode: "auto", exemptAgentIds: [] })).toBe(true);
		expect(raisesAgentPower({ ...base, agentMode: "auto" }, { ...base, agentMode: "monitor" })).toBe(false);
		expect(raisesAgentPower({ ...base, agentMode: "auto" }, { ...base, agentMode: "auto", agentThreshold: 90, chainMode: "auto" })).toBe(false);
	});
});

it("summarizes time to contain", () => {
	expect(summarizeTtc([])).toEqual({ count: 0, medianMs: null, p95Ms: null });
	expect(summarizeTtc([300, 100, 200])).toEqual({ count: 3, medianMs: 200, p95Ms: 300 });
});
