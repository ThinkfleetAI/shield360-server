/**
 * @jest-environment node
 *
 * SHIELD: agent identity coverage — one list of every AI agent: gateway
 * principals and the agents the inventory saw (coding agents, agents sending
 * traces, Microsoft 365 Copilot), each with its owner and their state, its
 * permissions only where the gateway governs them, and its flags. Owners for
 * inventory agents are assigned as members, keeping the free-text owner for
 * the inventory. The agents.owned check reads the same list and backs ISO/IEC
 * 42001 A.3.2, NIST AI RMF GOVERN 1.2, EU AI Act Art. 26 and OWASP ASI03/ASI10.
 */
import { createFakeDb } from "../../../../../test-support/agent-authorization";
import { goodEvidence } from "../../../../../test-support/controls-evidence";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { agentOwnershipEvidence, agentSourceOf, assignInventoryOwner, buildCoverage, isClaimableKey, parseAssignInput, type GatewayAgent } from "@/lib/platform/agent-authorization/coverage";
import { CHECKS } from "@/lib/platform/governance/controls/checks";
import { evidenceChecksOf } from "@/lib/platform/governance/controls/evaluate";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { saveRecord } from "@/lib/platform/governance/inventory/records";
import type { Evidence, InventoryAsset } from "@/lib/platform/governance/inventory/types";

const ev = (source: Evidence["source"], detail?: string): Evidence => ({ source, name: "x", count: 1, unit: "requests", first: null, last: null, ...(detail ? { detail } : {}) });

function asset(key: string, type: InventoryAsset["type"], evidence: Evidence[], patch: Partial<InventoryAsset> = {}): InventoryAsset {
	return {
		key,
		type,
		name: key.split(":")[1],
		vendor: "",
		active: true,
		firstSeen: null,
		lastSeen: "2026-10-13T00:00:00.000Z",
		usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 0, calls: 0 },
		people: [],
		machines: [],
		reportedUsers: 0,
		evidence,
		approval: "not_covered",
		approvalReason: "policy_off",
		outside: [],
		status: "not_covered",
		decisionExpired: false,
		record: null,
		findings: {},
		related: [],
		...patch,
	};
}

const record = (owner: string, ownerUserId: string | null = null) => ({
	owner,
	ownerUserId,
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
});

const gw = (id: string, patch: Partial<GatewayAgent> = {}): GatewayAgent => ({
	id,
	name: id,
	lastUsedAt: "2026-10-12T00:00:00.000Z",
	live: true,
	enrolled: true,
	ownerUserId: "u_active",
	grants: 2,
	dataAuthorizations: 1,
	reviewOverdue: false,
	...patch,
});

const ASSETS = [
	asset("tool:claudecode", "tool", [ev("collector_usage")], { record: record("Dana", "u_active") }),
	asset("tool:codex", "tool", [ev("traces", "coding")], { record: record("Platform team") }),
	asset("otel:support-agent", "agent", [ev("traces", "agent")], { record: record("Gone", "u_gone") }),
	asset("tool:microsoft365copilot", "tool", [ev("m365_copilot")]),
	// Not agents: a website, a model, an application without tools, the gateway's own entry, a retired agent, one not seen lately.
	asset("tool:chatgpt", "tool", [ev("site_activity")]),
	asset("model:gpt-4o", "model", [ev("traces")]),
	asset("otel:batch-job", "application", [ev("traces", "agent")]),
	asset("gateway:ag_1", "agent", [ev("gateway")]),
	asset("otel:retired-agent", "agent", [ev("traces")], { status: "retired" }),
	asset("otel:quiet-agent", "agent", [ev("traces")], { active: false }),
];

describe("which agents are listed", () => {
	it("lists gateway agents once, as principals, and the inventory's coding agents, traced agents and Copilot", () => {
		const { rows, summary } = buildCoverage({
			gateway: [gw("ag_1"), gw("ag_killed", { live: false }), gw("ag_loose", { enrolled: false, ownerUserId: null, grants: 1, dataAuthorizations: 0 })],
			assets: ASSETS,
			active: new Set(["u_active"]),
			overPrivilege: new Map([["ag_1", ["unused-grant" as const]]]),
		});
		expect(rows.map((r) => [r.key, r.source])).toEqual([
			["gateway:ag_1", "gateway"],
			["gateway:ag_loose", "gateway"],
			["tool:claudecode", "coding_agent"],
			["tool:codex", "coding_agent"],
			["otel:support-agent", "telemetry_agent"],
			["tool:microsoft365copilot", "copilot"],
		]);
		const by = Object.fromEntries(rows.map((r) => [r.key, r]));
		expect(by["gateway:ag_1"]).toMatchObject({ owner: { state: "active", userId: "u_active" }, permissions: { governed: true, enrolled: true, grants: 2, dataAuthorizations: 1 }, overPrivilege: ["unused-grant"] });
		expect(by["gateway:ag_loose"].owner.state).toBe("none");
		expect(by["tool:claudecode"]).toMatchObject({ owner: { state: "active" }, permissions: { governed: false } });
		expect(by["tool:codex"].owner).toEqual({ state: "unlinked", userId: null, text: "Platform team" });
		expect(by["otel:support-agent"].owner).toMatchObject({ state: "orphaned", userId: "u_gone" });
		expect(by["tool:microsoft365copilot"].owner.state).toBe("none");
		expect(summary).toEqual({
			agents: 6,
			owned: 3,
			ownerless: 2,
			orphaned: 1,
			unlinked: 1,
			overPrivileged: 1,
			reviewOverdue: 0,
			bySource: { gateway: 2, coding_agent: 2, telemetry_agent: 1, copilot: 1 },
		});
	});

	it("classifies a single asset and accepts owners only for inventory agents", () => {
		expect(agentSourceOf(asset("tool:cursor", "tool", [ev("app_activity")]))).toBeNull();
		expect(agentSourceOf(asset("tool:cursor", "tool", [ev("collector_usage")]))).toBe("coding_agent");
		expect(isClaimableKey("otel:support-agent")).toBe(true);
		expect(isClaimableKey("tool:claudecode")).toBe(true);
		for (const key of ["gateway:ag_1", "model:gpt-4o", "vendor:openai", "otel:", "", 7, "tool:\u0000x"]) expect(isClaimableKey(key)).toBe(false);
		expect(parseAssignInput({ key: "tool:codex", ownerUserId: " u_active " })).toEqual({ key: "tool:codex", ownerUserId: "u_active" });
		for (const body of [null, [], { key: "gateway:ag_1", ownerUserId: "u" }, { key: "tool:codex" }, { key: "tool:codex", ownerUserId: "a b" }]) expect(() => parseAssignInput(body)).toThrow();
	});
});

function seed() {
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
	const t = fake.table;
	t("project").push({ id: "proj_a", organisationId: "org_a" }, { id: "proj_b", organisationId: "org_b" });
	t("databaseConfig").push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
	t("user").push({ id: "u_active", email: "dana@northwind.example", name: "Dana Active" }, { id: "u_b", email: "b@other.example", name: "Other Org" });
	t("organisationUser").push({ organisationId: "org_a", userId: "u_active", role: "member" }, { organisationId: "org_b", userId: "u_b", role: "member" });
	t("agentIdentity").push(
		{ id: "ag_1", name: "release-writer", databaseConfigId: "cfg_a", revokedAt: null },
		{ id: "ag_loose", name: "loose-bot", databaseConfigId: "cfg_a", revokedAt: null },
		{ id: "ag_b", name: "other-org-bot", databaseConfigId: "cfg_b", revokedAt: null }
	);
	t("agentAuthorizationProfile").push({ id: "p1", agentId: "ag_1", databaseConfigId: "cfg_a", ownerUserId: "u_active", killedAt: null });
}

describe("evidence for agents.owned", () => {
	beforeEach(seed);

	it("counts every agent of this environment and names those without an active owner", async () => {
		const e = await agentOwnershipEvidence("cfg_a", ASSETS);
		expect(e).toMatchObject({ agents: 6, owned: 3, ownerless: 2, orphaned: 1, unlinked: 1, inventoryRead: true });
		expect(e.gaps).toEqual([
			{ name: "loose-bot", state: "none" },
			{ name: "support-agent", state: "orphaned" },
			{ name: "microsoft365copilot", state: "none" },
		]);
		// Without the inventory: gateway agents only, and it says so.
		expect(await agentOwnershipEvidence("cfg_a", null)).toMatchObject({ agents: 2, ownerless: 1, inventoryRead: false });
	});

	it("leaves out names not plain enough to quote", async () => {
		const odd = asset("otel:x", "agent", [ev("traces")], { name: "<script>alert(1)</script>" });
		const e = await agentOwnershipEvidence("cfg_b", [odd]);
		expect(e.ownerless).toBe(2);
		expect(e.gaps.map((g) => g.name)).toEqual(["other-org-bot"]);
	});
});

describe("the agents.owned check", () => {
	const run = (agentOwnership: unknown) => CHECKS["agents.owned"]({ ...goodEvidence(), agentOwnership } as never);

	it("is met, a gap naming the agents, partial, not applicable or unavailable as the evidence says", () => {
		expect(run({ agents: 4, owned: 4, ownerless: 0, orphaned: 0, unlinked: 1, inventoryRead: true, gaps: [] }).status).toBe("met");
		const gap = run({ agents: 9, owned: 2, ownerless: 3, orphaned: 4, unlinked: 0, inventoryRead: true, gaps: ["a", "b", "c", "d", "e", "f"].map((name) => ({ name, state: "none" })) });
		expect(gap.status).toBe("gap");
		expect(gap.reason).toContain("a, b, c, d, e and 2 more");
		expect(gap.counts).toMatchObject({ ownerless: 3, orphaned: 4 });
		expect(run({ agents: 2, owned: 2, ownerless: 0, orphaned: 0, unlinked: 0, inventoryRead: false, gaps: [] }).status).toBe("no_evidence");
		expect(run({ agents: 2, owned: 1, ownerless: 1, orphaned: 0, unlinked: 0, inventoryRead: false, gaps: [] }).status).toBe("gap");
		expect(run({ agents: 0, owned: 0, ownerless: 0, orphaned: 0, unlinked: 0, inventoryRead: true, gaps: [] }).status).toBe("not_applicable");
		expect(run(null).status).toBe("no_evidence");
		expect(run(undefined).status).toBe("not_applicable");
	});

	it("backs ISO/IEC 42001 A.3.2, NIST AI RMF GOVERN 1.6, 2.1 and MEASURE 2.8, EU AI Act Art. 26 and OWASP ASI03 and ASI10, US federal M-25-21 4(b)(v), and nothing else", () => {
		const backing = POLICY_PACKS.flatMap((pack) => pack.controls.filter((ctl) => evidenceChecksOf(pack, ctl).includes("agents.owned")).map((ctl) => `${pack.id}/${ctl.control_id}`)).sort();
		expect(backing).toEqual(["eu-ai-act/Art.26", "iso-42001/A.3.2", "nist-ai-rmf/GOVERN-1.6", "nist-ai-rmf/GOVERN-2.1", "nist-ai-rmf/MEASURE-2.8", "owasp-asi/ASI03", "owasp-asi/ASI10", "us-federal-ai/M-25-21 4(b)(v)"]);
	});
});

describe("assigning an owner to an inventory agent", () => {
	beforeEach(seed);

	it("links a member of this organization and keeps their name as the owner text, in this environment only", async () => {
		await saveRecord("cfg_a", "tool:codex", { owner: "Platform team" }, "u_admin");
		const result = await assignInventoryOwner("cfg_a", "tool:codex", "u_active", "u_admin");
		expect(result).toEqual({ previousOwnerUserId: null, previousOwnerText: true });
		const rows = fake.table("aiInventoryRecord");
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ databaseConfigId: "cfg_a", assetKey: "tool:codex", owner: "Dana Active", ownerUserId: "u_active", updatedByUserId: "u_admin" });
		// Another organisation's member, or a person in no organisation, is refused.
		await expect(assignInventoryOwner("cfg_a", "tool:codex", "u_b", "u_admin")).rejects.toMatchObject({ status: 400 });
		await expect(assignInventoryOwner("cfg_b", "tool:codex", "u_active", "u_admin")).rejects.toMatchObject({ status: 400 });
		expect(fake.table("aiInventoryRecord")).toHaveLength(1);
	});

	it("drops the member link when the owner is retyped as text in the inventory", async () => {
		await assignInventoryOwner("cfg_a", "tool:codex", "u_active", "u_admin");
		await saveRecord("cfg_a", "tool:codex", { owner: "Someone else" }, "u_admin");
		expect(fake.table("aiInventoryRecord")[0]).toMatchObject({ owner: "Someone else", ownerUserId: null });
		// Other fields leave the link alone.
		await assignInventoryOwner("cfg_a", "tool:codex", "u_active", "u_admin");
		await saveRecord("cfg_a", "tool:codex", { notes: "Reviewed." }, "u_admin");
		expect(fake.table("aiInventoryRecord")[0].ownerUserId).toBe("u_active");
	});
});
