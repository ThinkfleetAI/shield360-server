/**
 * @jest-environment node
 */
// The AI inventory put together from each source, and its approval worked out
// the way the approved-models report (#222) decides each use.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));

import {
	EMPTY_INPUT,
	assembleInventory,
	deriveApproval,
	effectiveStatus,
	filterAssets,
	summarise,
	toIso,
	vendorForConnector,
	vendorForModel,
	type InventoryInput,
} from "@/lib/platform/governance/inventory/assemble";
import { describeKey, isAssetKey, toolKey } from "@/lib/platform/governance/inventory/keys";
import { parseApprovedModelsPolicy, unapprovedFrom, type ApprovedModelsPolicy, type UseEvidence } from "@/lib/platform/governance/approved-models";
import type { HumanFields, InventoryAsset } from "@/lib/platform/governance/inventory/types";

const OFF: ApprovedModelsPolicy = { enabled: false, providers: [], models: [] };
const policy = (providers: string[], models: string[] = []): ApprovedModelsPolicy => ({ enabled: true, providers, models });

const input = (patch: Partial<InventoryInput>): InventoryInput => ({ ...EMPTY_INPUT(), ...patch });

const usage = (tool: string, model: string, user = "ana", host = "ana-mac", responses = 10) => ({
	tool,
	model,
	user,
	host,
	responses,
	tokens: responses * 100,
	first: "2026-09-01 10:00:00",
	last: "2026-09-20 10:00:00",
});

const record = (patch: Partial<HumanFields> = {}): HumanFields => ({
	owner: "",
	businessOwner: "",
	purpose: "",
	useCase: "",
	decidedByUserId: null,
	decidedAt: null,
	conditions: "",
	decisionExpiresAt: null,
	riskRating: null,
	riskRationale: "",
	notes: "",
	reviewedAt: null,
	statusOverride: null,
	detectedAt: null,
	updatedAt: null,
	updatedByUserId: null,
	...patch,
});

const find = (assets: InventoryAsset[], key: string) => {
	const asset = assets.find((a) => a.key === key);
	if (!asset) throw new Error(`no asset ${key} in ${assets.map((a) => a.key).join(", ")}`);
	return asset;
};

describe("assets from each source", () => {
	it("coding tool usage makes the tool, the model and the provider, with who and where", () => {
		const assets = assembleInventory(
			input({ usage: [usage("claude-code", "claude-sonnet-4", "ana", "ana-mac", 10), usage("claude-code", "claude-sonnet-4", "ben", "ben-pc", 5)] }),
			OFF,
			new Map()
		);
		const tool = find(assets, "tool:claudecode");
		expect(tool).toEqual(
			expect.objectContaining({ type: "tool", name: "claude-code", vendor: "anthropic", people: ["ana", "ben"], machines: ["ana-mac", "ben-pc"], active: true })
		);
		expect(tool.usage.responses).toBe(15);
		expect(tool.usage.tokens).toBe(1500);
		expect(tool.firstSeen).toBe("2026-09-01T10:00:00.000Z");
		expect(tool.lastSeen).toBe("2026-09-20T10:00:00.000Z");
		expect(tool.evidence).toEqual([expect.objectContaining({ source: "collector_usage", name: "claude-code", count: 15, unit: "responses" })]);
		expect(tool.related).toEqual(["model:claude-sonnet-4", "vendor:anthropic"]);

		expect(find(assets, "model:claude-sonnet-4")).toEqual(expect.objectContaining({ type: "model", vendor: "anthropic", people: ["ana", "ben"] }));
		expect(find(assets, "vendor:anthropic")).toEqual(expect.objectContaining({ type: "vendor", people: ["ana", "ben"] }));
	});

	it("the same product seen as a desktop app and a website is one tool with both as evidence", () => {
		const assets = assembleInventory(
			input({
				apps: [{ name: "ChatGPT", user: "ana", host: "ana-mac", seconds: 3600, first: "2026-09-02 09:00:00", last: "2026-09-03 09:00:00" }],
				sites: [{ name: "chatgpt", user: "ben", host: "ben-pc", seconds: 1800, first: "2026-09-01 09:00:00", last: "2026-09-04 09:00:00" }],
			}),
			OFF,
			new Map()
		);
		const tool = find(assets, "tool:chatgpt");
		expect(tool.vendor).toBe("openai");
		expect(tool.usage.seconds).toBe(5400);
		expect(tool.people).toEqual(["ana", "ben"]);
		expect(tool.evidence.map((e) => e.source)).toEqual(["app_activity", "site_activity"]);
		expect(find(assets, "vendor:openai").usage.seconds).toBe(5400);
	});

	it("a process talking to a provider directly is a tool, with the provider as evidence", () => {
		const assets = assembleInventory(
			input({ network: [{ provider: "openai", process: "python3", user: "ana", host: "ana-mac", samples: 7, first: "2026-09-01 00:00:00", last: "2026-09-02 00:00:00" }] }),
			OFF,
			new Map()
		);
		// SHIELD: a generic runtime is keyed per machine (keys.ts networkAssetKey).
		const tool = find(assets, "app:runtime:ana-mac|python3|");
		expect(tool.evidence).toEqual([expect.objectContaining({ source: "network", count: 7, unit: "samples", detail: "openai" })]);
		expect(tool.vendor).toBe("openai");
	});

	it("traces make an application, an agent when it calls tools, and a coding agent joins its tool", () => {
		const trace = (patch: Partial<InventoryInput["telemetry"][number]>) => ({
			agentKey: "k1",
			serviceName: "support-bot",
			source: "sdk",
			codingVendor: "",
			models: ["gpt-4o"],
			providers: ["openai"],
			toolCount: 0,
			requests: 40,
			users: 0,
			first: "2026-09-01 00:00:00",
			last: "2026-09-10 00:00:00",
			...patch,
		});
		const assets = assembleInventory(
			input({
				usage: [usage("claude-code", "claude-opus-4")],
				telemetry: [
					trace({}),
					trace({ agentKey: "k2", serviceName: "triage-agent", toolCount: 3, models: ["claude-sonnet-4"], providers: ["anthropic"] }),
					trace({ agentKey: "k3", serviceName: "claude-code", source: "coding", codingVendor: "claude-code", models: ["claude-opus-4"], providers: [], users: 12 }),
				],
			}),
			OFF,
			new Map()
		);
		expect(find(assets, "otel:k1")).toEqual(expect.objectContaining({ type: "application", name: "support-bot", vendor: "openai", related: ["model:gpt-4o"] }));
		expect(find(assets, "otel:k2").type).toBe("agent");
		expect(find(assets, "model:gpt-4o").evidence).toEqual([expect.objectContaining({ source: "traces", name: "support-bot", unit: "requests" })]);
		// The coding agent's traces land on the tool the collector already reports.
		const tool = find(assets, "tool:claudecode");
		expect(tool.evidence.map((e) => e.source)).toEqual(["collector_usage", "traces"]);
		expect(tool.reportedUsers).toBe(12);
		expect(assets.filter((a) => a.name === "claude-code")).toHaveLength(1);
	});

	it("the agent gateway makes its agents and the servers they reach, with calls and #224's findings", () => {
		const assets = assembleInventory(
			input({
				gatewayAgents: [{ id: "ag1", name: "Release bot", agentKey: null, createdAt: "2026-08-01T00:00:00.000Z", lastUsedAt: null, grants: 2 }],
				gatewayResources: [{ id: "tr1", kind: "mcp_server", name: "GitHub MCP", enabled: true, tools: 14, createdAt: "2026-08-01T00:00:00.000Z" }],
				gatewayCalls: [{ agentId: "ag1", resourceId: "tr1", calls: 30, first: "2026-09-01 00:00:00", last: "2026-09-05 00:00:00" }],
				accessFindings: new Map([["ag1", 2]]),
			}),
			policy(["openai"]),
			new Map()
		);
		const agent = find(assets, "gateway:ag1");
		expect(agent).toEqual(expect.objectContaining({ type: "agent", name: "Release bot", findings: { accessFindings: 2 } }));
		expect(agent.usage.calls).toBe(30);
		expect(agent.lastSeen).toBe("2026-09-05T00:00:00.000Z");
		const server = find(assets, "mcp:tr1");
		expect(server).toEqual(expect.objectContaining({ type: "mcp_server", related: ["gateway:ag1"] }));
		expect(server.evidence).toEqual(
			expect.arrayContaining([expect.objectContaining({ unit: "tools", count: 14 }), expect.objectContaining({ unit: "calls", count: 30 })])
		);
		// The approved list is about providers and models; a tool server has nothing to check.
		expect(server.approval).toBe("not_covered");
		expect(server.approvalReason).toBe("nothing_to_check");
	});

	it("a gateway agent linked to its traces is checked by the models the traces show", () => {
		const assets = assembleInventory(
			input({
				telemetry: [{ agentKey: "k9", serviceName: "ops-agent", source: "sdk", codingVendor: "", models: ["gpt-4o"], providers: ["openai"], toolCount: 2, requests: 1, users: 0, first: "", last: "" }],
				gatewayAgents: [{ id: "ag9", name: "ops-agent", agentKey: "k9", createdAt: "2026-08-01T00:00:00.000Z", lastUsedAt: null, grants: 1 }],
			}),
			policy(["anthropic"]),
			new Map()
		);
		expect(find(assets, "gateway:ag9")).toEqual(expect.objectContaining({ approval: "not_approved", related: ["otel:k9"] }));
	});

	it("subscriptions, connectors and keys make vendors and keys, with #220's issues on the key", () => {
		const assets = assembleInventory(
			input({
				subscriptions: [{ id: "s1", name: "Claude Team", vendor: "Anthropic", plan: "Team", seats: 12, createdAt: "2026-07-01T00:00:00.000Z" }],
				connectors: [{ source: "github_copilot", product: "Copilot Business seats", amount: 380.5, first: "2026-09-01", last: "2026-09-27" }],
				keys: [{ source: "openai_costs", keyId: "key_1", product: "OpenAI API", name: "backend", token: "[key_hint:fp_0123abcd]", createdAt: "2026-06-01T00:00:00.000Z", lastActivity: null }],
				keyIssues: new Map([["key_1", ["stale", "unowned"]]]),
			}),
			OFF,
			new Map()
		);
		expect(find(assets, "vendor:anthropic").evidence).toEqual([expect.objectContaining({ source: "subscription", name: "Claude Team", count: 12, unit: "seats", detail: "Team" })]);
		expect(find(assets, "vendor:github").evidence).toEqual([expect.objectContaining({ source: "connector", name: "github_copilot", count: 380.5, unit: "amount" })]);
		const key = find(assets, "api_key:openai_costs:key_1");
		expect(key).toEqual(expect.objectContaining({ type: "api_key", name: "backend", vendor: "openai", findings: { keyIssues: ["stale", "unowned"] } }));
		expect(key.evidence[0].detail).toBe("[key_hint:fp_0123abcd]");
		expect(find(assets, "vendor:openai").related).toEqual(["api_key:openai_costs:key_1"]);
	});

	it("what people recorded is attached, and an entry not seen lately stays in the register", () => {
		const records = new Map([
			["tool:claudecode", record({ owner: "Platform team", riskRating: "medium", riskRationale: "Code leaves the laptop", reviewedAt: "2026-09-01T00:00:00.000Z" })],
			["tool:oldtool", record({ statusOverride: "retired" })],
		]);
		const assets = assembleInventory(input({ usage: [usage("claude-code", "")] }), OFF, records);
		expect(find(assets, "tool:claudecode").record?.owner).toBe("Platform team");
		const old = find(assets, "tool:oldtool");
		expect(old).toEqual(expect.objectContaining({ active: false, type: "tool", name: "oldtool", status: "retired", lastSeen: null, evidence: [] }));
		// Seen assets first.
		expect(assets[assets.length - 1].key).toBe("tool:oldtool");
	});
});

describe("approval, as #222 decides it", () => {
	it("is not covered for anything while the approved list is off", () => {
		const assets = assembleInventory(input({ usage: [usage("codex", "gpt-5")] }), OFF, new Map());
		expect(assets.every((a) => a.approval === "not_covered" && a.approvalReason === "policy_off")).toBe(true);
	});

	it("honors a vendor approved by exception in the register until its decision expires", () => {
		const now = new Date("2026-10-12T12:00:00Z");
		const sites = [{ name: "perplexity", user: "ana", host: "ana-mac", seconds: 600, first: "2026-10-01 10:00:00", last: "2026-10-11 10:00:00" }];
		const excepted = (expires: string | null) =>
			new Map([["vendor:perplexity", record({ statusOverride: "exception", decisionExpiresAt: expires })], ["tool:perplexity", record({ statusOverride: "exception", decisionExpiresAt: expires })]]);
		const p = policy(["openai"], ["gpt-4o"]);

		const within = assembleInventory(input({ sites }), p, excepted("2026-10-21T00:00:00Z"), now);
		expect(find(within, "tool:perplexity").outside).toEqual([]);
		expect(find(within, "tool:perplexity").approval).toBe("approved");
		expect(find(within, "tool:perplexity").status).toBe("exception");
		expect(find(within, "vendor:perplexity").outside).toEqual([]);

		// Without the vendor's decision, or once it lapsed, the provider is outside the list again.
		const tool = new Map([["tool:perplexity", record({ statusOverride: "exception" })]]);
		expect(find(assembleInventory(input({ sites }), p, tool, now), "tool:perplexity").outside).toEqual([{ vendor: "perplexity", model: "", reason: "provider" }]);
		expect(find(assembleInventory(input({ sites }), p, excepted("2026-10-01T00:00:00Z"), now), "tool:perplexity").approval).toBe("not_approved");
		// A rejected or under-review vendor approves nothing.
		const review = new Map([["vendor:perplexity", record({ statusOverride: "under_review" })]]);
		expect(find(assembleInventory(input({ sites }), p, review, now), "tool:perplexity").approval).toBe("not_approved");
		// The list off: still not covered.
		expect(find(assembleInventory(input({ sites }), OFF, excepted(null), now), "tool:perplexity").approval).toBe("not_covered");
	});

	it("approves every model of an approved provider when no models are listed", () => {
		const assets = assembleInventory(input({ usage: [usage("claude-code", "claude-opus-4"), usage("codex", "gpt-5")] }), policy(["anthropic"]), new Map());
		expect(find(assets, "tool:claudecode").approval).toBe("approved");
		expect(find(assets, "model:claude-opus-4").approval).toBe("approved");
		const codex = find(assets, "tool:codex");
		expect(codex.approval).toBe("not_approved");
		expect(codex.outside).toEqual([{ vendor: "openai", model: "gpt-5", reason: "provider" }]);
		expect(find(assets, "vendor:openai").approval).toBe("not_approved");
		expect(find(assets, "vendor:anthropic").approval).toBe("approved");
	});

	it("matches listed models with * wildcards and past a provider prefix", () => {
		const p = policy(["anthropic"], ["claude-*"]);
		expect(deriveApproval(p, [{ vendor: "anthropic", model: "claude-sonnet-4-5" }]).approval).toBe("approved");
		expect(deriveApproval(p, [{ vendor: "anthropic", model: "anthropic/claude-3-haiku" }]).approval).toBe("approved");
		expect(deriveApproval(p, [{ vendor: "anthropic", model: "gpt-4o" }])).toEqual({
			approval: "not_approved",
			reason: "outside",
			outside: [{ vendor: "anthropic", model: "gpt-4o", reason: "model" }],
		});
		// A literal dot in a listed model is a dot, not "any character".
		expect(deriveApproval(policy(["openai"], ["gpt-4.1"]), [{ vendor: "openai", model: "gpt-4x1" }]).approval).toBe("not_approved");
		// Provider-only evidence is decided by the provider, whatever models are listed.
		expect(deriveApproval(p, [{ vendor: "anthropic", model: "" }]).approval).toBe("approved");
	});

	it("counts a coding tool as the provider its prompts pass through", () => {
		const p = policy(["cursor"]);
		const assets = assembleInventory(input({ usage: [usage("cursor", "claude-sonnet-4"), usage("claude-code", "claude-sonnet-4")] }), p, new Map());
		expect(find(assets, "tool:cursor").approval).toBe("approved");
		expect(find(assets, "tool:claudecode").approval).toBe("not_approved");
		// The same model reached through Cursor and through Claude Code: one of the uses is outside.
		const model = find(assets, "model:claude-sonnet-4");
		expect(model.approval).toBe("not_approved");
		expect(model.outside).toEqual([{ vendor: "anthropic", model: "claude-sonnet-4", reason: "provider" }]);
	});

	it("flags exactly the tools the approved-models report lists as outside", () => {
		const rows = [
			usage("claude-code", "claude-opus-4"),
			usage("claude-code", "claude-3-haiku"),
			usage("codex", "gpt-5"),
			usage("cursor", "gpt-4o"),
			usage("gemini-cli", "gemini-2.5-pro"),
			usage("windsurf", "swe-1"),
		];
		// Saved the way Visibility → Setup saves it: "Windsurf" is normalised to its vendor.
		const [err, p] = parseApprovedModelsPolicy({ enabled: true, providers: ["anthropic", "cursor", "Windsurf"], models: ["claude-opus-*", "gpt-4o", "swe-*"] });
		if (err || !p) throw new Error(err || "policy");
		const evidence: UseEvidence[] = rows.map((r) => ({
			kind: "usage",
			name: r.tool,
			vendor: require("@/lib/platform/collector/ai-catalog").vendorForTool(r.tool),
			model: r.model,
			user: r.user,
			host: r.host,
			responses: r.responses,
			tokens: r.tokens,
			first: r.first,
			last: r.last,
		}));
		const report = new Set(unapprovedFrom(p, evidence).items.map((i) => i.name));
		const assets = assembleInventory(input({ usage: rows }), p, new Map());
		const flagged = new Set(assets.filter((a) => a.type === "tool" && a.approval === "not_approved").map((a) => a.name));
		expect(flagged).toEqual(report);
		expect(Array.from(flagged).sort()).toEqual(["claude-code", "codex", "gemini-cli"]);
	});

	it("lets a recorded status stand in for the derived approval", () => {
		const assets = assembleInventory(
			input({ usage: [usage("codex", "gpt-5")] }),
			policy(["anthropic"]),
			new Map([["tool:codex", record({ statusOverride: "exception" })]])
		);
		const codex = find(assets, "tool:codex");
		expect(codex.approval).toBe("not_approved");
		expect(codex.status).toBe("exception");
	});
});

describe("summary and filters", () => {
	const assets = assembleInventory(
		input({ usage: [usage("claude-code", "claude-opus-4"), usage("codex", "gpt-5", "ben", "ben-pc")] }),
		policy(["anthropic"]),
		new Map([
			["tool:claudecode", record({ owner: "Platform team", riskRating: "high", riskRationale: "Writes code", reviewedAt: "2026-09-01T00:00:00.000Z" })],
			["tool:gone", record({ statusOverride: "retired" })],
		])
	);

	it("counts the register", () => {
		const s = summarise(assets);
		expect(s.total).toBe(assets.length);
		expect(s.active).toBe(assets.length - 1);
		expect(s.byType.tool).toBe(3);
		expect(s.notApproved).toBe(assets.filter((a) => a.status === "not_approved").length);
		expect(s.notApproved).toBeGreaterThan(0);
		expect(s.highRisk).toBe(1);
		// Reviewed and retired entries need no review.
		expect(s.unreviewed).toBe(assets.length - 2);
		expect(s.unowned).toBe(assets.length - 2);
	});

	it("filters by type, status, risk, owner, vendor and name", () => {
		expect(filterAssets(assets, { type: "model" }).map((a) => a.key).sort()).toEqual(["model:claude-opus-4", "model:gpt-5"]);
		expect(filterAssets(assets, { status: "retired" }).map((a) => a.key)).toEqual(["tool:gone"]);
		expect(filterAssets(assets, { risk: "high" }).map((a) => a.key)).toEqual(["tool:claudecode"]);
		expect(filterAssets(assets, { risk: "unrated" })).toHaveLength(assets.length - 1);
		expect(filterAssets(assets, { owner: "platform" }).map((a) => a.key)).toEqual(["tool:claudecode"]);
		expect(filterAssets(assets, { owner: "unassigned" })).toHaveLength(assets.length - 1);
		expect(filterAssets(assets, { vendor: "OpenAI", type: "tool" }).map((a) => a.key)).toEqual(["tool:codex"]);
		expect(filterAssets(assets, { q: "opus" }).map((a) => a.key)).toEqual(["model:claude-opus-4"]);
	});
});

describe("keys and names", () => {
	it("accepts only well-formed asset keys", () => {
		expect(isAssetKey("tool:cursor")).toBe(true);
		expect(isAssetKey("api_key:openai_costs:key_1")).toBe(true);
		expect(isAssetKey("otel:svc|prod")).toBe(true);
		for (const bad of ["", "cursor", "tool:", "unknown:x", "tool:a\nb", "x".repeat(300), 42, null]) expect(isAssetKey(bad)).toBe(false);
	});

	it("keeps a tool's key when only its spelling differs", () => {
		expect(toolKey("Claude Code")).toBe(toolKey("claude-code"));
		expect(describeKey("gateway:ag1")).toEqual({ type: "agent", name: "ag1" });
		expect(describeKey("api_key:openai_costs:key_1")).toEqual({ type: "api_key", name: "key_1" });
		expect(describeKey("otel:k1")).toEqual({ type: "application", name: "k1" });
	});

	it("names the vendor of models and connectors", () => {
		expect(vendorForModel("claude-3-5-sonnet")).toBe("anthropic");
		expect(vendorForModel("o3-mini")).toBe("openai");
		expect(vendorForModel("anthropic/claude-3-haiku")).toBe("anthropic");
		expect(vendorForModel("gemini-2.5-pro")).toBe("google");
		expect(vendorForModel("something-else")).toBe("");
		expect(vendorForConnector("chatgpt_enterprise")).toBe("openai");
		expect(vendorForConnector("aws_bedrock")).toBe("aws");
		expect(vendorForConnector("mistral_costs")).toBe("mistral");
	});

	it("reads ClickHouse and ISO timestamps alike", () => {
		expect(toIso("2026-09-01 10:00:00")).toBe("2026-09-01T10:00:00.000Z");
		expect(toIso("2026-09-01")).toBe("2026-09-01T00:00:00.000Z");
		expect(toIso("1970-01-01 00:00:00")).toBeNull();
		expect(toIso("\\N")).toBeNull();
		expect(toIso("")).toBeNull();
	});
});

describe("recorded decisions", () => {
	const NOW = new Date("2026-10-01T12:00:00Z");

	it("stands in for the approved list until it expires, then the list decides again", () => {
		const exception = record({ statusOverride: "exception", decisionExpiresAt: "2026-10-31T00:00:00.000Z" });
		expect(effectiveStatus(exception, "not_approved", NOW)).toEqual({ status: "exception", decisionExpired: false });
		expect(effectiveStatus(exception, "not_approved", new Date("2026-10-31T00:00:00Z"))).toEqual({ status: "not_approved", decisionExpired: true });
		expect(effectiveStatus(record({ statusOverride: "rejected" }), "approved", NOW)).toEqual({ status: "rejected", decisionExpired: false });
		expect(effectiveStatus(null, "not_covered", NOW)).toEqual({ status: "not_covered", decisionExpired: false });
	});

	it("counts rejected assets still in use and lapsed decisions, and lists rejected first", () => {
		const records = new Map([
			["tool:cursor", record({ statusOverride: "rejected" })],
			["tool:codex", record({ statusOverride: "exception", decisionExpiresAt: "2026-09-30T00:00:00.000Z" })],
			["tool:retired-thing", record({ statusOverride: "rejected" })],
		]);
		const assets = assembleInventory(input({ usage: [usage("codex", "gpt-5"), usage("cursor", "")] }), OFF, records, NOW);
		expect(assets[0].key).toBe("tool:cursor");
		expect(find(assets, "tool:codex")).toEqual(expect.objectContaining({ status: "not_covered", decisionExpired: true }));
		const summary = summarise(assets);
		// The rejected entry that was not seen is rejected, not in use.
		expect(summary.rejectedInUse).toBe(1);
		expect(summary.decisionsExpired).toBe(1);
	});
});

// SHIELD: code security — AI components a scan lists are "found in code" evidence.
describe("found in code", () => {
	const code = (app: string, count = 2) => ({ app, targetType: "filesystem", targetName: app, scannedAt: "2026-09-20T10:00:00.000Z", components: ["npm:@langchain/core@0.3.0", "npm:openai@4.0.0"], count });
	const telemetry = { agentKey: "k1", serviceName: "orders", source: "sdk", codingVendor: "", models: [], providers: [], toolCount: 0, requests: 5, users: 0, first: "2026-09-19 10:00:00", last: "2026-09-19 10:00:00" };

	it("puts the evidence on the app's traced asset when it sends traces under the same name", () => {
		const assets = assembleInventory(input({ telemetry: [telemetry], code: [code("orders")] }), OFF, new Map());
		const app = assets.find((a) => a.key === "otel:k1")!;
		expect(app.evidence).toContainEqual(expect.objectContaining({ source: "code", name: "orders", count: 2, unit: "components", detail: "filesystem · npm:@langchain/core@0.3.0, npm:openai@4.0.0" }));
		expect(assets.find((a) => a.key === "code:orders")).toBeUndefined();
	});

	it("lists an app known only from its scans, without counting a vendor or model as used", () => {
		const assets = assembleInventory(input({ code: [code("billing", 7)] }), OFF, new Map());
		expect(assets.map((a) => a.key)).toEqual(["code:billing"]);
		expect(assets[0]).toMatchObject({ type: "application", name: "billing" });
		expect(assets[0].evidence[0].detail).toBe("filesystem · npm:@langchain/core@0.3.0, npm:openai@4.0.0 +5");
		expect(describeKey("code:billing")).toEqual({ type: "application", name: "billing" });
		expect(isAssetKey("code:billing")).toBe(true);
	});
});
