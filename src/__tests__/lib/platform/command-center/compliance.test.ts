/**
 * @jest-environment node
 *
 * SHIELD: business command centers — Compliance & Risk. Readiness comes from
 * the stored daily statuses, audits carry the gaps in their scope, only the
 * caller's own database config is read, parts a role cannot read are left
 * out, and an Auditor can change nothing and sees no names of people.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";
import { accountsOf, awaitingDecision, complianceCommandCenter, readinessOf, usageOf, type ComplianceReadDeps, type ComplianceViewer } from "@/lib/platform/command-center/compliance";

const NOW = new Date("2026-11-17T12:00:00Z");

const asset = (key: string, over: Record<string, unknown> = {}) => ({
	key,
	type: "tool",
	name: key,
	vendor: "v",
	active: true,
	people: ["ann", "bob"],
	reportedUsers: 0,
	status: "not_approved",
	record: null,
	...over,
});

const INVENTORY = {
	assets: [
		asset("tool:cursor"),
		asset("tool:copilot", { status: "approved", people: ["Ann", "carl"] }),
		asset("mcp_server:github", { type: "mcp_server", status: "not_covered", people: ["dan"] }),
		asset("agent:old", { type: "agent", active: false }),
	],
	summary: {},
} as never;

const FINDINGS = [
	{ id: "f1", title: "Late one", severity: "high", owner: "Ann Smith", dueDate: "2026-11-01", overdue: true, reviewDue: false, framework: "iso_42001", status: "open" },
	{ id: "f2", title: "On time", severity: "low", owner: "", dueDate: "2026-12-01", overdue: false, reviewDue: true, framework: "", status: "open" },
];

function deps(overrides: Partial<ComplianceReadDeps> = {}): ComplianceReadDeps & { calls: Record<string, unknown[][]> } {
	const calls: Record<string, unknown[][]> = {};
	const base: ComplianceReadDeps = {
		inventory: async () => INVENTORY,
		lifecycle: async () => new Map([["mcp_server:github", "new"]]),
		findings: async () => FINDINGS as never,
		risks: async () => [{ id: "r1", title: "Model leaks data", level: "high", status: "open", owner: "Ann Smith" }, { id: "r2", title: "Closed", level: "critical", status: "closed", owner: "" }] as never,
		overview: async () => ({ dataProtection: { blocked: 3, redacted: 2, warned: 1 }, injection: { blocked: 4 }, policies: { violations: 5 }, holds: { active: 1 } }) as never,
		agents: async () => ({ agents: 4, enrolled: 3, overdue: 1, orphaned: 1, pending: 2, denied7d: 6 }),
		leastPrivilege: async () => ({ lookbackDays: 30, agents: 4, grants: 9, findings: [{ agentId: "a1" }, { agentId: "a1" }, { agentId: "a2" }] }) as never,
		accounts: async () => [
			{ kind: "company", userName: "ann", hostName: "h1", tool: "claude" },
			{ kind: "personal", userName: "bob", hostName: "h2", tool: "chatgpt" },
			{ kind: "other_org", userName: "Bob", hostName: "h2", tool: "claude" },
		] as never,
		blueprintDrift: async () => 2,
		snapshots: async () => ({
			day: "2026-11-16",
			rows: [
				{ framework: "iso_42001", controlId: "A.1", status: "met" },
				{ framework: "iso_42001", controlId: "A.2", status: "gap" },
				{ framework: "iso_42001", controlId: "A.3", status: "no_evidence" },
				{ framework: "iso_42001", controlId: "A.4", status: "not_applicable" },
				{ framework: "eu_ai_act", controlId: "E.1", status: "met" },
			],
		}),
		audits: async () => [
			{ id: "au1", title: "Q4 audit", framework: "iso_42001", controlIds: ["A.2"], plannedDate: new Date("2026-12-01T00:00:00Z"), status: "planned" },
			{ id: "au2", title: "Full audit", framework: "iso_42001", controlIds: [], plannedDate: new Date("2026-12-10T00:00:00Z"), status: "planned" },
		],
		holds: async () => [{ id: "h1", name: "Matter A", reference: "LIT-1", createdAt: new Date("2026-10-01T00:00:00Z"), custodians: [{ type: "person", name: "ann" }] }],
		pendingRequests: async () => 3,
		frameworkOrder: async () => ["eu_ai_act", "iso_42001"],
		...overrides,
	};
	const wrapped = Object.fromEntries(
		Object.entries(base).map(([k, fn]) => [
			k,
			(...args: unknown[]) => {
				(calls[k] ??= []).push(args);
				return (fn as (...a: unknown[]) => unknown)(...args);
			},
		])
	) as unknown as ComplianceReadDeps;
	return Object.assign(wrapped, { calls });
}

const EDITOR: ComplianceViewer = { auditor: false, canReadRisks: true, canReadInventory: true, canViewHolds: true, canDecideApps: true, canManageFindings: true, canPlaceHold: true, canReleaseHold: true, canExportEvidence: true };
const AUDITOR: ComplianceViewer = { auditor: true, canReadRisks: true, canReadInventory: true, canViewHolds: false, canDecideApps: false, canManageFindings: false, canPlaceHold: false, canReleaseHold: false, canExportEvidence: true };

beforeEach(() => clearCommandCenterCache());

describe("pure helpers", () => {
	it("works readiness out of the controls that apply", () => {
		const rows = readinessOf([{ framework: "iso_42001", status: "met", count: 3 }, { framework: "iso_42001", status: "gap", count: 1 }, { framework: "iso_42001", status: "not_applicable", count: 5 }], "2026-11-16", { iso_42001: "ISO/IEC 42001" }, ["iso_42001"]);
		expect(rows).toEqual([{ id: "iso_42001", name: "ISO/IEC 42001", readiness: 0.75, met: 3, gap: 1, noEvidence: 0, notApplicable: 5, day: "2026-11-16" }]);
	});

	it("lists active assets nobody decided on, new ones first", () => {
		const list = awaitingDecision((INVENTORY as { assets: never[] }).assets, new Map([["mcp_server:github", "new"]]));
		expect(list.map((a) => a.key)).toEqual(["mcp_server:github", "tool:cursor"]);
	});

	it("counts people once whatever the case, and accounts by kind", () => {
		expect(usageOf(INVENTORY).people).toBe(4);
		expect(accountsOf([{ kind: "personal", userName: "Bob", hostName: "h", tool: "x" }, { kind: "other_org", userName: "bob", hostName: "h", tool: "x" }])).toEqual(
			expect.objectContaining({ personal: 1, otherOrg: 1, riskPeople: 1, tools: [{ tool: "x", personal: 1, otherOrg: 1 }] })
		);
	});
});

describe("complianceCommandCenter", () => {
	it("reads the caller's own database config for every part", async () => {
		const d = deps();
		await complianceCommandCenter("cfg-a", EDITOR, NOW, d);
		for (const [name, calls] of Object.entries(d.calls)) {
			if (name === "frameworkOrder") continue;
			for (const args of calls) expect([name, args[0]]).toEqual([name, "cfg-a"]);
		}
	});

	it("answers the four questions and the posture", async () => {
		const data = await complianceCommandCenter("cfg-a", EDITOR, NOW, deps());
		expect(data.frameworks.map((f) => [f.id, f.readiness])).toEqual([["eu_ai_act", 1], ["iso_42001", 1 / 3]]);
		expect(data.posture).toEqual({ highRisks: 1, activeHolds: 1, auditsDue: 2, overdueFindings: 1 });
		expect(data.usage).toEqual(expect.objectContaining({ people: 4, tools: 2, mcpServers: 1, agents: 0 }));
		expect(data.behavior).toEqual({ dataBlocked: 3, dataRedacted: 2, dataWarned: 1, injectionBlocked: 4, policyViolations: 5, agentDenied7d: 6, blueprintDrift: 2 });
		expect(data.access).toEqual(expect.objectContaining({ agents: 4, overPrivileged: 2, ownerless: 2, reviewOverdue: 1, pendingElevations: 2 }));
		expect(data.access?.newConnectors.map((c) => c.key)).toEqual(["mcp_server:github"]);
		expect(data.accounts).toEqual(expect.objectContaining({ company: 1, personal: 1, otherOrg: 1, riskPeople: 1 }));
	});

	it("gives each audit the gaps in its scope", async () => {
		const data = await complianceCommandCenter("cfg-a", EDITOR, NOW, deps());
		expect(data.attention.audits.map((a) => [a.id, a.gapControls])).toEqual([
			["au1", ["A.2"]],
			["au2", ["A.2", "A.3"]],
		]);
		expect(data.attention.findings.map((f) => f.id)).toEqual(["f1"]);
		expect(data.attention.reviewDue).toBe(1);
		expect(data.attention.pendingRequests).toBe(3);
	});

	it("lets an Auditor change nothing, and shows them no hold names or risk owners", async () => {
		const data = await complianceCommandCenter("cfg-a", AUDITOR, NOW, deps());
		expect(data.can).toEqual({ decideApps: false, manageFindings: false, placeHold: false, releaseHold: false, exportEvidence: true, readOnly: true });
		expect(data.holds).toBeNull();
		expect(data.attention.risks).toEqual([{ id: "r1", title: "Model leaks data", level: "high", owner: "" }]);
	});

	it("leaves out risks and the inventory for a role that cannot read them", async () => {
		const d = deps();
		const data = await complianceCommandCenter("cfg-a", { ...EDITOR, canReadRisks: false, canReadInventory: false }, NOW, d);
		expect(d.calls.risks).toBeUndefined();
		expect(d.calls.inventory).toBeUndefined();
		expect(data.posture.highRisks).toBeNull();
		expect(data.usage).toBeNull();
		expect(data.attention.apps).toEqual([]);
	});

	it("shows a new account its setup steps, and keeps going when a part fails", async () => {
		const d = deps({
			inventory: async () => ({ assets: [], summary: {} }) as never,
			findings: async () => [],
			snapshots: async () => ({ day: null, rows: [] }),
			audits: async () => [],
			accounts: async () => {
				throw new Error("down");
			},
		});
		const data = await complianceCommandCenter("cfg-a", EDITOR, NOW, d);
		expect(data.setup).toEqual({ inventory: false, frameworks: false, findings: false, audits: false });
		expect(data.accounts).toBeNull();
		expect(data.unavailable).toEqual(["accounts"]);
	});
});
