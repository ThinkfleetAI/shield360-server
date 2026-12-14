/**
 * @jest-environment node
 *
 * SHIELD: inbound agents — the library: the policy's defaults and parsing,
 * which roles may read, manage and export, the evidence the agents.authorized
 * control and the evidence package read (applicable once an inbound decision
 * has been recorded), and retention.
 */
import { createFakeDb } from "../../../../../test-support/agent-authorization";

const fake = createFakeDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return fake.db;
	},
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/vault/external/request", () => ({ storeRequestTenant: jest.fn(async () => [null, "cfg_a"]) }));

import { CHECKS } from "@/lib/platform/governance/controls/checks";
import { agentAuthorizationEvidence, readAgentAuthorizationPeriod } from "@/lib/platform/agent-authorization/evidence";
import { inboundEvidence, pruneInboundDecisions } from "@/lib/platform/inbound-agents/log";
import { getInboundPolicy, normaliseOperator, parsePolicyInput, toPolicy } from "@/lib/platform/inbound-agents/policy";
import { inboundRouteContext } from "@/lib/platform/inbound-agents/route-context";
import { DEFAULT_INBOUND_POLICY, INBOUND_LIMITS } from "@/lib/platform/inbound-agents/types";
import { systemRole } from "@/lib/rbac/catalog";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { goodEvidence } from "../../../../../test-support/controls-evidence";

const DAY = 86_400_000;
const NOW = new Date("2026-10-20T12:00:00.000Z");

beforeEach(() => {
	for (const k of Object.keys(fake.tables)) fake.tables[k] = [];
});

describe("policy", () => {
	it("defaults to observe, nothing required, any verified operator, no online check, no assurance asked for", async () => {
		expect(DEFAULT_INBOUND_POLICY).toEqual({ mode: "observe", requireAgent: false, operators: [], requireOnBehalfOf: false, online: false, minAssurance: "none" });
		expect((await getInboundPolicy("cfg_a")).policy).toEqual(DEFAULT_INBOUND_POLICY);
		// The defaults are never shared: changing one answer cannot change the next.
		const p = toPolicy(null);
		p.operators.push("acme.com");
		expect(toPolicy(null).operators).toEqual([]);
		expect(Object.isFrozen(DEFAULT_INBOUND_POLICY)).toBe(true);
	});

	it("reads a stored value it no longer knows as the default", () => {
		expect(toPolicy({ mode: "strict", requireAgent: true, operators: ["acme.com"], requireOnBehalfOf: false, online: true, minAssurance: "sworn" })).toEqual({
			mode: "observe",
			requireAgent: true,
			operators: ["acme.com"],
			requireOnBehalfOf: false,
			online: true,
			minAssurance: "none",
		});
	});

	it("takes a domain (lower case) or an organization id as an operator", () => {
		expect(normaliseOperator(" Acme.COM ")).toBe("acme.com");
		expect(normaliseOperator("clx0abc_DEF-1")).toBe("clx0abc_DEF-1");
		for (const bad of ["", "http://acme.com", "acme..com", "a b", "x".repeat(65), "*.acme.com", 7, null]) expect(normaliseOperator(bad)).toBeNull();
		// A bare word is an organisation id.
		expect(normaliseOperator("acme")).toBe("acme");
	});

	it("parses a whole policy and de-duplicates operators", () => {
		const parsed = parsePolicyInput({ mode: "enforce", requireAgent: true, operators: ["acme.com", "ACME.com", "org_1"], requireOnBehalfOf: true, online: false });
		expect(parsed).toEqual({ ok: true, policy: { mode: "enforce", requireAgent: true, operators: ["acme.com", "org_1"], requireOnBehalfOf: true, online: false, minAssurance: "none" } });
		for (const level of ["none", "unverified", "named", "delegated"]) {
			const p = parsePolicyInput({ ...DEFAULT_INBOUND_POLICY, minAssurance: level });
			expect(p.ok && p.policy.minAssurance).toBe(level);
		}
		expect(parsePolicyInput({ ...DEFAULT_INBOUND_POLICY, minAssurance: "high" }).ok).toBe(false);
		expect(parsePolicyInput({ ...DEFAULT_INBOUND_POLICY, minAssurance: null }).ok).toBe(false);
		expect(parsePolicyInput(null).ok).toBe(false);
		expect(parsePolicyInput([]).ok).toBe(false);
		expect(parsePolicyInput({ ...DEFAULT_INBOUND_POLICY, extra: 1 }).ok).toBe(false);
	});
});

describe("who may do what", () => {
	const holds = (role: string, key: string) => {
		const r = systemRole(role)!;
		return r.permissions.includes("*") || r.permissions.includes(key);
	};

	it("reads with agent_authorization.read, manages with agent_authorization.manage, exports with compliance.evidence.export", () => {
		// Security runs agents: reads and changes the receiver policy; exporting evidence stays with compliance.
		expect(["agent_authorization.read", "agent_authorization.manage"].every((k) => holds("security", k))).toBe(true);
		expect(holds("security", "compliance.evidence.export")).toBe(false);
		// Compliance reads and exports, and changes nothing.
		expect(holds("compliance", "agent_authorization.read") && holds("compliance", "compliance.evidence.export")).toBe(true);
		expect(holds("compliance", "agent_authorization.manage")).toBe(false);
		// Analysts read only.
		expect(holds("analyst", "agent_authorization.read")).toBe(true);
		expect(holds("analyst", "agent_authorization.manage") || holds("analyst", "compliance.evidence.export")).toBe(false);
		// Owners and administrators do everything.
		for (const role of ["owner", "admin"]) expect(["agent_authorization.read", "agent_authorization.manage", "compliance.evidence.export"].every((k) => holds(role, k))).toBe(true);
	});

	it("never lets an Auditor change the policy, whatever their grants say", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "aud", organisationId: "org_a", roleKey: "auditor", auditor: { databaseConfigId: "cfg_a", expiresAt: null, ended: false }, permissions: new Set(["agent_authorization.read", "agent_authorization.manage"]) });
		const ctx = await inboundRouteContext(new Request("http://localhost/api/inbound-agents"));
		expect(ctx.denied).toBeUndefined();
		expect((ctx as { canManage: boolean }).canManage).toBe(false);
	});
});

const decision = (patch: Record<string, unknown> = {}) => ({
	id: `d_${Math.random().toString(36).slice(2)}`,
	databaseConfigId: "cfg_a",
	status: "verified",
	decision: "allow",
	blocked: false,
	operatorId: "org_acme",
	operatorName: "Acme",
	operatorDomain: "acme.com",
	checkedAt: new Date(NOW.getTime() - DAY),
	createdAt: new Date(NOW.getTime() - DAY),
	...patch,
});

describe("evidence", () => {
	const window = { start: new Date(NOW.getTime() - 30 * DAY), end: NOW };

	it("counts the period's inbound decisions of the environment only", async () => {
		fake.tables.inboundAgentDecision = [
			decision(),
			decision({ decision: "deny", blocked: true }),
			decision({ decision: "deny", operatorId: "org_other", operatorName: "Other" }),
			decision({ checkedAt: new Date(NOW.getTime() - 40 * DAY) }),
			decision({ databaseConfigId: "cfg_b" }),
		];
		expect(await inboundEvidence("cfg_a", window)).toEqual({ decisions: 3, denied: 2, blocked: 1, operators: 2 });
		expect((await agentAuthorizationEvidence("cfg_a", window, NOW)).inbound).toEqual({ decisions: 3, denied: 2, blocked: 1, operators: 2 });
		const period = await readAgentAuthorizationPeriod("cfg_a", "2026-09-20", "2026-10-19", 100, NOW);
		expect(period.summary.inbound.decisions).toBe(3);
		expect(period.inboundOperators.map((o) => o.id).sort()).toEqual(["org_acme", "org_other"]);
	});

	const run = (agentAuthorization: Record<string, unknown>) => CHECKS["agents.authorized"]({ ...goodEvidence(), agentAuthorization: agentAuthorization as never });
	const none = { agents: 0, enrolled: 0, unenrolled: 0, overdueReviews: 0, reviews: 0, decisions: { allow: 0, deny: 0, needsApproval: 0 } };

	it("is not applicable with no agents and no inbound decision", () => {
		expect(run(none).status).toBe("not_applicable");
		expect(run({ ...none, inbound: { decisions: 0, denied: 0, blocked: 0, operators: 0 } }).status).toBe("not_applicable");
	});

	it("is applicable once an inbound decision has been recorded", () => {
		const r = run({ ...none, inbound: { decisions: 12, denied: 3, blocked: 1, operators: 2 } });
		expect(r.status).toBe("met");
		expect(r.reason).toMatch(/applicable once an inbound decision has been recorded/);
		expect(r.counts).toMatchObject({ inboundDecisions: 12, inboundDenied: 3, inboundOperators: 2 });
	});

	it("still reports a gap in the environment's own agents, and adds the inbound counts to a met reason", () => {
		expect(run({ ...none, agents: 2, enrolled: 1, unenrolled: 1, inbound: { decisions: 5, denied: 0, blocked: 0, operators: 1 } }).status).toBe("gap");
		const met = run({ ...none, agents: 2, enrolled: 2, inbound: { decisions: 5, denied: 1, blocked: 0, operators: 1 } });
		expect(met.status).toBe("met");
		expect(met.reason).toMatch(/Inbound agents: 5 calls/);
	});
});

describe("retention", () => {
	it("deletes inbound decisions past the retention, in every environment", async () => {
		const old = new Date(NOW.getTime() - (INBOUND_LIMITS.retentionDays + 1) * DAY);
		fake.tables.inboundAgentDecision = [decision({ id: "keep" }), decision({ id: "old_a", createdAt: old }), decision({ id: "old_b", databaseConfigId: "cfg_b", createdAt: old })];
		expect(await pruneInboundDecisions(NOW)).toBe(2);
		expect(fake.table("inboundAgentDecision").map((r) => r.id)).toEqual(["keep"]);
	});
});
