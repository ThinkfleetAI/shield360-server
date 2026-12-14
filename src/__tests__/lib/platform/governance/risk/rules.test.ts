/**
 * @jest-environment node
 *
 * The rules that fill the risk register from what was observed: which
 * findings each one turns into a risk, how likely and how serious it rates
 * them, which assets it links, and that the evidence it keeps is counts,
 * dates and links — never people.
 */
import {
	MAX_CANDIDATES_PER_RUN,
	agentSequence,
	decisionLapsed,
	deriveRisks,
	keyHygiene,
	likelihoodFromCount,
	personalAiAccounts,
	promptInjection,
	rejectedInUse,
	sensitiveData,
	shadowAi,
	typeLabel,
	unapprovedModel,
	unownedAsset,
	unusedAccess,
	violationsByAsset,
	type RuleInput,
	type ViolationSignal,
} from "@/lib/platform/governance/risk/rules";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";

const NOW = new Date("2026-09-30T12:00:00.000Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

const asset = (key: string, patch: Partial<InventoryAsset> = {}): InventoryAsset => ({
	key,
	type: "tool",
	name: key.split(":")[1],
	vendor: "openai",
	active: true,
	firstSeen: daysAgo(60),
	lastSeen: daysAgo(1),
	usage: { responses: 10, tokens: 1000, seconds: 0, samples: 0, requests: 0, calls: 0 },
	people: ["ana", "ben"],
	machines: ["ana-mac"],
	reportedUsers: 0,
	evidence: [],
	approval: "approved",
	approvalReason: "inside",
	outside: [],
	status: "approved",
	decisionExpired: false,
	record: null,
	findings: {},
	related: [],
	...patch,
});

const record = (patch: Partial<NonNullable<InventoryAsset["record"]>> = {}): NonNullable<InventoryAsset["record"]> => ({
	owner: "",
	businessOwner: "",
	purpose: "",
	useCase: "",
	riskRating: null,
	riskRationale: "",
	notes: "",
	reviewedAt: null,
	statusOverride: null,
	decidedByUserId: null,
	decidedAt: null,
	conditions: "",
	decisionExpiresAt: null,
	detectedAt: null,
	updatedAt: null,
	updatedByUserId: null,
	...patch,
});

const signal = (patch: Partial<ViolationSignal>): ViolationSignal => ({
	category: "sensitive_data",
	outcome: "warned",
	severity: "warning",
	tool: "cursor",
	model: "",
	count: 1,
	people: 1,
	first: daysAgo(3),
	last: daysAgo(1),
	...patch,
});

const input = (patch: Partial<RuleInput> = {}): RuleInput => ({ assets: [], violations: [], now: NOW, lookbackDays: 90, windowDays: 30, ...patch });

describe("likelihood", () => {
	it("rises with how often it was seen, and drops by one when not seen for two weeks", () => {
		expect([1, 2, 5, 25, 100].map((n) => likelihoodFromCount(n, daysAgo(1), NOW))).toEqual([1, 2, 3, 4, 5]);
		expect(likelihoodFromCount(100, daysAgo(20), NOW)).toBe(4);
		expect(likelihoodFromCount(1, daysAgo(20), NOW)).toBe(1);
	});
});

describe("rejected asset still in use", () => {
	it("raises a risk for an active rejected asset only, likelier the more recently it was seen", () => {
		const assets = [
			asset("tool:codex", { status: "rejected", lastSeen: daysAgo(2) }),
			asset("tool:old", { status: "rejected", active: false }),
			asset("tool:cursor", { status: "approved" }),
			asset("tool:month", { status: "rejected", lastSeen: daysAgo(20) }),
		];
		const risks = rejectedInUse(input({ assets }));
		expect(risks.map((r) => [r.autoKey, r.likelihood, r.impact, r.category])).toEqual([
			["rejected_in_use:tool:codex", 5, 4, "unapproved_ai"],
			["rejected_in_use:tool:month", 4, 4, "unapproved_ai"],
		]);
		expect(risks[0].assetKeys).toEqual(["tool:codex"]);
		expect(risks[0].evidence).toEqual(expect.objectContaining({ people: 2, machines: 1, link: "/compliance/ai-inventory/asset?key=tool%3Acodex", windowDays: 90 }));
		expect(risks[0].evidenceLastAt?.toISOString()).toBe(daysAgo(2));
	});
});

describe("shadow AI", () => {
	it("raises a risk for a tool in use outside the list with no decision, not for a model or vendor", () => {
		const assets = [
			asset("tool:chatgpt", { status: "not_approved", approval: "not_approved", people: Array.from({ length: 12 }, (_, i) => `p${i}`), related: ["model:gpt-5", "vendor:openai", "tool:x"] }),
			asset("model:gpt-5", { type: "model", status: "not_approved", approval: "not_approved" }),
			asset("tool:review", { status: "under_review", approval: "not_approved" }),
		];
		const risks = shadowAi(input({ assets }));
		expect(risks).toHaveLength(1);
		expect(risks[0]).toEqual(expect.objectContaining({ autoKey: "shadow_ai:tool:chatgpt", category: "shadow_ai", likelihood: 5, impact: 3, assetKeys: ["tool:chatgpt", "model:gpt-5", "vendor:openai"] }));
	});
});

describe("asset type in a risk title", () => {
	it("lower-cases a word but keeps an acronym's capitals", () => {
		expect(typeLabel({ type: "tool" })).toBe("AI tool");
		expect(typeLabel({ type: "api_key" })).toBe("API key");
		expect(typeLabel({ type: "mcp_server" })).toBe("MCP server or API");
		expect(typeLabel({ type: "model" })).toBe("model");
		expect(typeLabel({ type: "application" })).toBe("AI application");
	});
});

describe("unowned asset", () => {
	it("raises a risk for a heavily used or high-rated asset nobody owns", () => {
		const assets = [
			asset("tool:busy", { people: Array.from({ length: 10 }, (_, i) => `p${i}`) }),
			asset("tool:rated", { record: record({ riskRating: "high", riskRationale: "x" }) }),
			asset("tool:quiet"),
			asset("tool:owned", { people: Array.from({ length: 10 }, (_, i) => `p${i}`), record: record({ owner: "Platform team" }) }),
			asset("tool:retired", { status: "retired", people: Array.from({ length: 10 }, (_, i) => `p${i}`) }),
		];
		const risks = unownedAsset(input({ assets }));
		expect(risks.map((r) => [r.autoKey, r.impact])).toEqual([
			["unowned_asset:tool:busy", 3],
			["unowned_asset:tool:rated", 4],
		]);
	});
});

describe("unused access", () => {
	it("raises a risk for an agent the access review found holding unused grants", () => {
		const risks = unusedAccess(input({ assets: [asset("gateway:ag1", { type: "agent", name: "Support bot", findings: { accessFindings: 3 } }), asset("gateway:ag2", { type: "agent" })] }));
		expect(risks).toHaveLength(1);
		expect(risks[0]).toEqual(expect.objectContaining({ autoKey: "unused_access:gateway:ag1", category: "excessive_agency", likelihood: 3, impact: 4 }));
		expect(risks[0].evidence).toEqual(expect.objectContaining({ count: 3, unit: "grants", link: "/agent-access" }));
	});
});

describe("lapsed decision", () => {
	it("raises a risk for a decision past its expiry", () => {
		const assets = [
			asset("tool:exc", { decisionExpired: true, record: record({ statusOverride: "exception", decisionExpiresAt: daysAgo(2) }) }),
			asset("tool:rev", { decisionExpired: true, record: record({ statusOverride: "under_review", decisionExpiresAt: daysAgo(2) }) }),
			asset("tool:live", { record: record({ statusOverride: "exception", decisionExpiresAt: daysAgo(-10) }) }),
		];
		expect(decisionLapsed(input({ assets })).map((r) => [r.autoKey, r.impact, r.category])).toEqual([
			["decision_lapsed:tool:exc", 3, "compliance"],
			["decision_lapsed:tool:rev", 2, "compliance"],
		]);
	});
});

describe("key hygiene", () => {
	it("raises a risk for a flagged key, more serious when nobody answers for it", () => {
		const assets = [
			asset("api_key:openai_costs:k1", { type: "api_key", findings: { keyIssues: ["owner-disabled"] } }),
			asset("api_key:openai_costs:k2", { type: "api_key", findings: { keyIssues: ["stale"] } }),
			asset("api_key:openai_costs:k3", { type: "api_key" }),
		];
		expect(keyHygiene(input({ assets })).map((r) => [r.autoKey, r.likelihood, r.impact, r.evidence.link])).toEqual([
			["key_hygiene:api_key:openai_costs:k1", 4, 4, "/costs?tab=keys"],
			["key_hygiene:api_key:openai_costs:k2", 3, 2, "/costs?tab=keys"],
		]);
	});
});

describe("violation rules", () => {
	const known = new Set(["tool:cursor", "model:gpt-5", "tool:claudecode"]);

	it("unapproved model: one risk per model, more serious when a request got through, linked to the model and tool", () => {
		const violations = [
			signal({ category: "unapproved_model", outcome: "blocked", model: "GPT-5", tool: "cursor", count: 30 }),
			signal({ category: "unapproved_model", outcome: "warned", model: "gpt-5", tool: "claude code", count: 2 }),
			signal({ category: "unapproved_model", outcome: "blocked", model: "o9", tool: "cursor", count: 1 }),
			signal({ category: "unapproved_model", outcome: "allowed", model: "ok-model", count: 100 }),
		];
		const risks = unapprovedModel(input({ violations }), known);
		expect(risks.map((r) => [r.autoKey, r.likelihood, r.impact])).toEqual([
			["unapproved_model:gpt-5", 4, 4],
			["unapproved_model:o9", 1, 3],
		]);
		expect(risks[0].assetKeys).toEqual(["tool:cursor", "tool:claudecode", "model:gpt-5"]);
		expect(risks[0].evidence).toEqual(expect.objectContaining({ count: 32, link: "/compliance/policies?tab=violations&category=unapproved_model", windowDays: 30 }));
		expect(risks[0].evidence.facts).toEqual(expect.objectContaining({ blocked: 30, warned: 2 }));
	});

	it("sensitive data: warned or sent anyway, never blocked or masked; sent anyway is likelier and impact follows severity", () => {
		const violations = [
			signal({ outcome: "warned", severity: "warning", tool: "cursor", count: 4 }),
			signal({ outcome: "sent_anyway", severity: "critical", tool: "cursor", count: 1, people: 3 }),
			signal({ outcome: "blocked", severity: "critical", tool: "chatgpt", count: 50 }),
			signal({ outcome: "masked", severity: "critical", tool: "chatgpt", count: 50 }),
		];
		const risks = sensitiveData(input({ violations }), known);
		expect(risks).toHaveLength(1);
		expect(risks[0]).toEqual(expect.objectContaining({ autoKey: "sensitive_data:cursor", category: "data_leakage", likelihood: 4, impact: 5, assetKeys: ["tool:cursor"] }));
		expect(risks[0].evidence.people).toBe(3);
		// Counts and links only: nobody is named.
		expect(JSON.stringify(risks[0])).not.toMatch(/ana|ben/);
	});

	it("prompt injection: one risk per agent, most serious when a detection was not blocked", () => {
		const violations = [
			signal({ category: "prompt_injection", outcome: "blocked", severity: "critical", tool: "claude code", count: 6 }),
			signal({ category: "prompt_injection", outcome: "warned", severity: "critical", tool: "cursor", count: 1 }),
		];
		expect(promptInjection(input({ violations }), known).map((r) => [r.autoKey, r.impact, r.category])).toEqual([
			["prompt_injection:claudecode", 4, "prompt_injection"],
			["prompt_injection:cursor", 5, "prompt_injection"],
		]);
	});

	it("agent sequences: impact follows the policy's severity", () => {
		const violations = [signal({ category: "sequence", outcome: "blocked", severity: "critical", tool: "cursor", count: 2 })];
		expect(agentSequence(input({ violations }), known)[0]).toEqual(expect.objectContaining({ autoKey: "agent_sequence:cursor", category: "excessive_agency", impact: 5, likelihood: 2 }));
	});

	it("counts each asset's violations by severity, from the tools and models they name, leaving out allowed ones", () => {
		const counts = violationsByAsset(
			[
				signal({ severity: "critical", tool: "cursor", count: 2 }),
				signal({ category: "unapproved_model", severity: "warning", tool: "cursor", model: "gpt-5", count: 3 }),
				signal({ outcome: "allowed", severity: "critical", tool: "cursor", count: 9 }),
				signal({ tool: "unknown-tool", count: 5 }),
			],
			known
		);
		expect(counts.get("tool:cursor")).toEqual({ critical: 2, warning: 3, info: 0 });
		expect(counts.get("model:gpt-5")).toEqual({ critical: 0, warning: 3, info: 0 });
		expect(counts.has("tool:unknowntool")).toBe(false);
	});
});

describe("deriveRisks", () => {
	it("runs every rule, worst first, one risk per autoKey, at most the cap", () => {
		const assets = [asset("tool:codex", { status: "rejected" }), asset("gateway:ag1", { type: "agent", findings: { accessFindings: 1 } })];
		const violations = [signal({ outcome: "sent_anyway", severity: "critical", count: 200 })];
		const risks = deriveRisks(input({ assets, violations }));
		expect(risks.map((r) => r.source)).toEqual(["sensitive_data", "rejected_in_use", "unused_access"]);
		expect(new Set(risks.map((r) => r.autoKey)).size).toBe(risks.length);

		const many = Array.from({ length: MAX_CANDIDATES_PER_RUN + 20 }, (_, i) => asset(`tool:t${i}`, { status: "rejected" }));
		expect(deriveRisks(input({ assets: many }))).toHaveLength(MAX_CANDIDATES_PER_RUN);
		expect(deriveRisks(input({ assets: many }), 5)).toHaveLength(5);
	});
});

// SHIELD: AI account identity.
describe("personal AI accounts", () => {
	const signal = (patch: Record<string, unknown> = {}) => ({
		tool: "claude-code",
		kind: "personal" as const,
		readings: 4,
		people: 3,
		machines: 4,
		plans: ["claude_max"],
		first: daysAgo(20),
		last: daysAgo(1),
		...patch,
	});

	it("raises one shadow-AI risk per tool and kind, with counts and plan tiers, never who", () => {
		const risks = personalAiAccounts(input({ accounts: [signal(), signal({ tool: "cursor", kind: "other_org", people: 1, readings: 1, machines: 1, plans: ["business"], last: daysAgo(30) })] }));
		expect(risks.map((r) => [r.autoKey, r.source, r.category])).toEqual([
			["personal_ai_account:claude-code:personal", "personal_ai_account", "shadow_ai"],
			["personal_ai_account:cursor:other_org", "personal_ai_account", "shadow_ai"],
		]);
		expect(risks[0].title).toBe("Claude Code used with personal accounts");
		expect(risks[1].title).toBe("Cursor used with another organization's accounts");
		expect(risks[0]).toMatchObject({ likelihood: 4, impact: 3 });
		// Fewer people, and not seen for a month: less likely.
		expect(risks[1].likelihood).toBe(2);
		expect(risks[0].evidence).toMatchObject({ count: 4, unit: "accounts", people: 3, machines: 4, link: "/visibility/ai-accounts?risk=1", facts: { tool: "claude-code", kind: "personal", plans: "claude_max" } });
	});

	it("raises nothing without readings, and runs as part of deriveRisks", () => {
		expect(personalAiAccounts(input())).toEqual([]);
		expect(personalAiAccounts(input({ accounts: [signal({ readings: 0 })] }))).toEqual([]);
		expect(deriveRisks(input({ accounts: [signal()] })).map((r) => r.source)).toContain("personal_ai_account");
	});
});
