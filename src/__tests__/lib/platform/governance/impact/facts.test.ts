/**
 * @jest-environment node
 *
 * SHIELD: AI system impact assessments — the pre-fill. Each fact carries its
 * source and the page it came from; a source that cannot be read makes its
 * facts unavailable (never zero) and the rest are still built; people are
 * counted by team, never named, with small teams folded together; linked
 * risks and findings are carried by id, level and status, never by title.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { buildFacts, eventIsAsset, usersByTeam, type FactInputs } from "@/lib/platform/governance/impact/facts";
import { readFacts, type FactReaders } from "@/lib/platform/governance/impact/sources";
import { factSummary } from "@/lib/platform/governance/impact/report";
import type { ImpactFact } from "@/lib/platform/governance/impact/types";

const NOW = new Date("2026-10-12T12:00:00.000Z");

const asset = (key: string, patch: Record<string, unknown> = {}) => ({
	key,
	type: "application",
	name: "support-assistant",
	vendor: "openai",
	active: true,
	firstSeen: "2026-09-20T00:00:00.000Z",
	lastSeen: "2026-10-12T00:00:00.000Z",
	usage: { responses: 0, tokens: 1200, seconds: 0, samples: 0, requests: 640, calls: 0 },
	people: ["ana", "ben", "cleo", "dev", "elif"],
	machines: ["m1"],
	reportedUsers: 0,
	evidence: [{ source: "traces", name: "support-assistant", count: 640, unit: "requests", first: null, last: null }],
	approval: "approved",
	approvalReason: "inside",
	outside: [],
	status: "approved",
	decisionExpired: false,
	record: { owner: "Ana Lima", riskRating: "medium", reviewedAt: "2026-09-01T00:00:00.000Z", decidedAt: null, decisionExpiresAt: null, conditions: "" },
	findings: {},
	related: ["model:gpt-4o-mini", "vendor:openai"],
	...patch,
});
const ASSETS = [
	asset("otel:support"),
	{ ...asset("model:gpt-4o-mini"), type: "model", name: "gpt-4o-mini", related: [] },
	{ ...asset("vendor:openai"), type: "vendor", name: "openai", status: "approved", related: [] },
	{ ...asset("gateway:agent1"), type: "agent", name: "support-triage-bot", related: [] },
];
const DEPARTMENTS = new Map([
	["ana", "Support"],
	["ben", "Support"],
	["cleo", "Support"],
	["dev", "Legal"],
]);

const inputs = (patch: Partial<FactInputs> = {}): FactInputs => ({
	key: "otel:support",
	periodDays: 30,
	now: NOW,
	assets: ASSETS as never,
	departments: DEPARTMENTS,
	guard: {
		outcomes: [
			{ client: "support-assistant", outcome: "masked", events: 9 },
			{ client: "support-assistant", outcome: "sent_anyway", events: 2 },
			{ client: "support-assistant", outcome: "allowed", events: 50 },
			{ client: "chatgpt", outcome: "blocked", events: 7 },
		],
		kinds: [
			{ client: "support-assistant", kind: "email", events: 8 },
			{ client: "support-assistant", kind: "phone-us", events: 4 },
			{ client: "chatgpt", kind: "ssn", events: 7 },
		],
	},
	injection: [
		{ client: "support-assistant", agent: "", outcome: "blocked", events: 2 },
		{ client: "claude-code", agent: "", outcome: "warned", events: 5 },
	],
	access: "not_applicable",
	evaluations: [
		{ evaluation: "Hallucination", runs: 40, flagged: 2 },
		{ evaluation: "Bias", runs: 40, flagged: 0 },
	],
	risks: [{ id: "risk1", category: "data_leakage", level: "high", status: "treating" }],
	findings: [{ id: "cfinding0000000000000001", severity: "high", status: "open" }],
	...patch,
});
const factOf = <K extends ImpactFact["id"]>(facts: ImpactFact[], id: K) => facts.find((f) => f.id === id) as ImpactFact<K>;

describe("buildFacts", () => {
	it("builds every fact for the asset with its source and the page it came from", () => {
		const out = buildFacts(inputs());
		expect(out.asset).toEqual({ key: "otel:support", type: "application", name: "support-assistant", vendor: "openai", found: true });
		expect(out.period).toEqual({ days: 30, from: "2026-09-12", to: "2026-10-12" });
		expect(out.unavailable).toEqual([]);
		expect(out.facts.map((f) => [f.id, f.source, f.available])).toEqual([
			["usage", "inventory", true],
			["data_protection", "data_protection", true],
			["prompt_injection", "prompt_injection", true],
			["models", "inventory", true],
			["agent_access", "agent_access", true],
			["evaluations", "evaluations", true],
			["risks", "risk_register", true],
			["decision", "inventory", true],
		]);
		for (const f of out.facts) expect(f.href).toMatch(/^\/[a-z]/);
		expect(factOf(out.facts, "usage").href).toBe("/compliance/ai-inventory/asset?key=otel%3Asupport");

		expect(factOf(out.facts, "usage").data).toEqual(expect.objectContaining({ users: 5, machines: 1, requests: 640, teamsKnown: true, usersWithoutTeam: 1, usersByTeam: [{ team: "Support", users: 3 }, { team: "other", users: 1 }] }));
		// Only this asset's events; allowed requests are not events; kinds counted apart from events.
		expect(factOf(out.facts, "data_protection").data).toEqual({ events: 11, blocked: 0, masked: 9, warned: 0, sentAnyway: 2, kinds: [{ kind: "email", events: 8 }, { kind: "phone-us", events: 4 }] });
		expect(factOf(out.facts, "prompt_injection").data).toEqual({ detections: 2, blocked: 2, warned: 0, notEnforceable: 0 });
		expect(factOf(out.facts, "models").data).toEqual({ models: [{ key: "model:gpt-4o-mini", name: "gpt-4o-mini", status: "approved" }], vendors: [{ key: "vendor:openai", name: "openai", status: "approved" }] });
		expect(factOf(out.facts, "agent_access").data).toEqual(expect.objectContaining({ applicable: false }));
		expect(factOf(out.facts, "evaluations").data).toEqual({ applicable: true, runs: 80, flagged: 2, byType: [{ evaluation: "Bias", runs: 40, flagged: 0 }, { evaluation: "Hallucination", runs: 40, flagged: 2 }] });
		expect(factOf(out.facts, "risks").data).toEqual({ risks: [{ id: "risk1", category: "data_leakage", level: "high", status: "treating" }], findings: [{ id: "cfinding0000000000000001", severity: "high", status: "open" }] });
		expect(factOf(out.facts, "decision").data).toEqual(expect.objectContaining({ status: "approved", riskRating: "medium", hasOwner: true, hasConditions: false }));
	});

	it("never names a person: no user names, no owner, no titles", () => {
		const text = JSON.stringify(buildFacts(inputs()));
		for (const name of ["ana", "ben", "cleo", "dev", "elif", "Ana Lima"]) expect(text).not.toContain(`"${name}"`);
		expect(text).not.toContain("Ana Lima");
	});

	it("marks a source that could not be read unavailable, with no data, and builds the rest", () => {
		const out = buildFacts(inputs({ guard: null, departments: null, risks: null }));
		expect(out.unavailable.sort()).toEqual(["data_protection", "directory", "risk_register"]);
		expect(factOf(out.facts, "data_protection")).toEqual(expect.objectContaining({ available: false, data: null }));
		expect(factOf(out.facts, "risks")).toEqual(expect.objectContaining({ available: false, data: null }));
		// The usage still shows, without teams.
		expect(factOf(out.facts, "usage").data).toEqual(expect.objectContaining({ users: 5, teamsKnown: false, usersByTeam: [] }));
		expect(factSummary(factOf(out.facts, "data_protection"))).toMatch(/Unavailable/);

		const noInventory = buildFacts(inputs({ assets: null }));
		expect(noInventory.unavailable).toContain("inventory");
		expect(noInventory.asset).toEqual(expect.objectContaining({ key: "otel:support", found: false }));
		for (const id of ["usage", "models", "decision"] as const) expect(factOf(noInventory.facts, id).available).toBe(false);
	});

	it("reads a gateway agent's grants and its unused access", () => {
		const out = buildFacts(
			inputs({
				key: "gateway:agent1",
				access: {
					grants: [
						{ resourceId: "res1", tools: ["search", "get_page"] },
						{ resourceId: "res2", tools: [] },
					],
					findings: [{ issue: "unused-tools", tools: ["get_page"] }, { issue: "unused-grant" }, { issue: "all-tools", tools: ["query"] }],
				},
				evaluations: "not_applicable",
			})
		);
		expect(factOf(out.facts, "agent_access").data).toEqual({ applicable: true, grants: 2, resources: 2, tools: 2, calls: 0, unusedGrants: 1, unusedTools: 1, broadGrants: 1, idle: false });
		expect(factOf(out.facts, "evaluations").data).toEqual({ applicable: false, runs: 0, flagged: 0, byType: [] });
	});

	it("knows an asset not seen in the period from its key alone", () => {
		const out = buildFacts(inputs({ key: "tool:claudecode" }));
		expect(out.asset).toEqual({ key: "tool:claudecode", type: "tool", name: "claudecode", vendor: "", found: false });
		expect(factOf(out.facts, "usage").data).toEqual(expect.objectContaining({ active: false, users: 0 }));
	});
});

describe("helpers", () => {
	it("counts people by team and folds teams under three people into 'other'", () => {
		expect(usersByTeam(["a", "b", "c", "d", "e", "e"], new Map([["a", "Eng"], ["b", "Eng"], ["c", "Eng"], ["d", "Legal"]]), "other")).toEqual({ teams: [{ team: "Eng", users: 3 }, { team: "other", users: 1 }], withoutTeam: 1 });
	});

	it("matches events to the asset by its tool key, or by name for applications and agents", () => {
		expect(eventIsAsset({ key: "tool:claudecode", name: "Claude Code" }, "claude-code")).toBe(true);
		expect(eventIsAsset({ key: "otel:abc", name: "support-assistant" }, "Support Assistant")).toBe(true);
		expect(eventIsAsset({ key: "gateway:a1", name: "triage-bot" }, "", "triage-bot")).toBe(true);
		expect(eventIsAsset({ key: "model:gpt-4o", name: "gpt-4o" }, "gpt-4o")).toBe(false);
		expect(eventIsAsset({ key: "otel:abc", name: "" }, "")).toBe(false);
	});
});

describe("readFacts", () => {
	const readers = (patch: Partial<FactReaders> = {}): FactReaders => ({
		inventory: jest.fn(async () => ASSETS as never),
		departments: jest.fn(async () => DEPARTMENTS),
		guard: jest.fn(async () => inputs().guard!),
		injection: jest.fn(async () => inputs().injection!),
		access: jest.fn(async () => ({ grants: [], findings: [] })),
		evaluations: jest.fn(async () => [{ evaluation: "Hallucination", runs: 4, flagged: 1 }]),
		risks: jest.fn(async () => ({ risks: [], findings: [] })),
		...patch,
	});

	it("reads each source over the period for the one environment", async () => {
		const r = readers();
		const out = await readFacts("cfg_a", "otel:support", 7, NOW, r);
		expect(r.inventory).toHaveBeenCalledWith("cfg_a", NOW, 7);
		expect(r.guard).toHaveBeenCalledWith("cfg_a", { start: new Date(NOW.getTime() - 7 * 86_400_000), end: NOW });
		// Evaluations of the application's own traces, by its service name; no agent grants for an application.
		expect(r.evaluations).toHaveBeenCalledWith("cfg_a", "support-assistant", expect.any(Object));
		expect(r.access).not.toHaveBeenCalled();
		expect(r.risks).toHaveBeenCalledWith("cfg_a", "otel:support");
		expect(out.unavailable).toEqual([]);
		expect(factOf(out.facts, "evaluations").data).toEqual(expect.objectContaining({ runs: 4, flagged: 1 }));
	});

	it("names a failing source unavailable and still builds every other fact", async () => {
		const r = readers({ injection: jest.fn(async () => Promise.reject(new Error("ClickHouse down"))), departments: jest.fn(async () => Promise.reject(new Error("no directory"))) });
		const out = await readFacts("cfg_a", "otel:support", 30, NOW, r);
		expect(out.unavailable.sort()).toEqual(["directory", "prompt_injection"]);
		expect(factOf(out.facts, "prompt_injection").available).toBe(false);
		expect(factOf(out.facts, "data_protection").available).toBe(true);
		expect(factOf(out.facts, "usage").data).toEqual(expect.objectContaining({ teamsKnown: false }));
	});

	it("reads a gateway agent's access by its agent id, and nothing to evaluate", async () => {
		const r = readers();
		const out = await readFacts("cfg_a", "gateway:agent1", 30, NOW, r);
		expect(r.access).toHaveBeenCalledWith("cfg_a", "agent1", NOW, 30);
		expect(r.evaluations).not.toHaveBeenCalled();
		expect(factOf(out.facts, "agent_access").data).toEqual(expect.objectContaining({ applicable: true }));
		expect(factOf(out.facts, "evaluations").data).toEqual(expect.objectContaining({ applicable: false }));
	});

	it("says the inventory is unavailable when it cannot be read, and still builds the event facts", async () => {
		const out = await readFacts("cfg_a", "otel:support", 30, NOW, readers({ inventory: jest.fn(async () => Promise.reject(new Error("down"))) }));
		expect(out.unavailable).toEqual(expect.arrayContaining(["inventory", "evaluations"]));
		expect(factOf(out.facts, "prompt_injection").available).toBe(true);
	});
});
