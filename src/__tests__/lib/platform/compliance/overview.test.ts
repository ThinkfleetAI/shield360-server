/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));
jest.mock("@/lib/platform/collector/policy", () => ({ getCollectorPolicy: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		legalHold: { findMany: jest.fn() },
		auditEvent: { groupBy: jest.fn(), count: jest.fn(), findMany: jest.fn() },
	},
}));

import prisma from "@/lib/prisma";
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { EMPTY_CODING_AGENTS } from "@/lib/platform/compliance/coding-agents";
import { getComplianceOverview, overviewForAuditor, type ComplianceOverview } from "@/lib/platform/compliance/overview";
import { DATA_ACCESS_RECORD_RETENTION_DAYS } from "@/lib/platform/retention/periods";

const read = intelligenceDataCollector as jest.Mock;
const tenantRead = connectorDataCollector as jest.Mock;
const window = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-19T00:00:00Z") };

beforeEach(() => {
	jest.clearAllMocks();
	read.mockResolvedValue({ data: [], err: null });
	tenantRead.mockResolvedValue({ data: [], err: null });
	(getCollectorPolicy as jest.Mock).mockResolvedValue({ agentGuard: "block", agentGuardFiles: true });
	(prisma.legalHold.findMany as jest.Mock).mockResolvedValue([
		{ status: "active", custodians: [{ type: "person", name: "ana" }, { type: "computer", name: "mac" }], preservedCounts: { a: 10, b: 5 } },
		{ status: "active", custodians: [{ type: "person", name: "ana" }], preservedCounts: { a: 1 } },
		{ status: "released", custodians: [{ type: "person", name: "bo" }], preservedCounts: { a: 99 } },
	]);
	(prisma.auditEvent.groupBy as jest.Mock).mockResolvedValue([
		{ category: "change", _count: { _all: 4 } },
		{ category: "access", _count: { _all: 6 } },
	]);
	(prisma.auditEvent.count as jest.Mock).mockResolvedValue(2);
	(prisma.auditEvent.findMany as jest.Mock).mockResolvedValue([
		{ createdAt: new Date("2026-09-18T09:00:00Z"), actorEmail: "ana@acme.test", action: "visibility.spend-report.export", targetType: "person", targetId: "bo" },
	]);
});

describe("compliance overview", () => {
	it("counts only active holds, their people and their records", async () => {
		const o = await getComplianceOverview("tenant-a", window, "org-1");
		expect(o.holds).toEqual({ active: 2, released: 1, recordsHeld: 16, custodians: 2 });
	});

	it("keeps every query inside the tenant", async () => {
		await getComplianceOverview("tenant-a", window, "org-1");
		for (const [params, , tenant] of read.mock.calls) {
			expect(params.query).toContain("database_config_id = 'tenant-a'");
			expect(tenant).toBe("tenant-a");
		}
		expect(read.mock.calls.length).toBeGreaterThan(1);
	});

	it("includes the audit summary for an admin and leaves it out otherwise", async () => {
		const admin = await getComplianceOverview("tenant-a", window, "org-1");
		expect(admin.audit).toMatchObject({ records: 10, changes: 4, access: 6, failedSignIns: 2, denied: 2 });
		expect(admin.audit?.recentAccess[0]).toMatchObject({ actor: "ana@acme.test", target: "person: bo" });

		const member = await getComplianceOverview("tenant-a", window, null);
		expect(member.audit).toBeNull();
		expect(prisma.auditEvent.groupBy).toHaveBeenCalledTimes(1);
	});

	it("says how long each kind of data is kept", async () => {
		const o = await getComplianceOverview("tenant-a", window, null);
		expect(o.retention).toEqual(
			expect.arrayContaining([
				{ source: "Websites visited", days: 30 },
				{ source: "Data protection events", days: 2557 },
				{ source: "Audit log", days: null, note: expect.stringContaining("indefinitely") },
				{ source: "Records under legal hold", days: null, note: expect.stringContaining("released") },
			])
		);
	});

	it("folds what the coding agents did into the overview, read on the tenant's own connection", async () => {
		tenantRead.mockResolvedValue({
			data: [
				{ session_id: "s1", vendor: "claude-code", user: "ana", permission_mode: "bypassPermissions", capture_mode: "full", billing_mode: "", commits: 1, prs: 0, accepts: 2, rejects: 0, subagents: 0 },
			],
			err: null,
		});
		const o = await getComplianceOverview("tenant-a", window, null);
		expect(o.codingAgents).toMatchObject({ sessions: 1, people: 1, permissionsBypassed: 1, commits: 1, editsAccepted: 2, billingUnknown: 1 });
		expect(tenantRead.mock.calls[0][2]).toBe("tenant-a");
		expect(tenantRead.mock.calls[0][0].query).toContain("FROM otel_traces");
	});

	it("still answers when the coding-agent sessions cannot be read", async () => {
		tenantRead.mockRejectedValue(new Error("connection refused"));
		const o = await getComplianceOverview("tenant-a", window, null);
		expect(o.codingAgents).toEqual(EMPTY_CODING_AGENTS);
		expect(o.holds.active).toBe(2);
	});

	it("includes the traces in what is kept", async () => {
		const o = await getComplianceOverview("tenant-a", window, null);
		expect(o.retention).toEqual(expect.arrayContaining([expect.objectContaining({ source: "AI sessions and traces", days: 30 })]));
	});

	// SHIELD: agent data gateway — access records have a horizon too, aged out by the daily job.
	it("includes the data gateway's access records in what is kept", async () => {
		const o = await getComplianceOverview("tenant-a", window, null);
		expect(o.retention).toEqual(expect.arrayContaining([expect.objectContaining({ source: "Data gateway access records", days: DATA_ACCESS_RECORD_RETENTION_DAYS })]));
	});

	it("reports the guard as off when no policy can be read", async () => {
		(getCollectorPolicy as jest.Mock).mockRejectedValue(new Error("no config"));
		expect((await getComplianceOverview("tenant-a", window, null)).guard).toMatchObject({ level: "off", files: false });
	});
});

describe("the overview an Auditor reads", () => {
	// SHIELD: role views — it is their home page, and their access excludes people and their work.
	const full = {
		dataProtection: { events: 3, blocked: 1, redacted: 1, warned: 1, people: 2, trend: [], topKinds: [{ kind: "email", events: 3, blocked: 1 }], topPeople: [{ userName: "alice@example.com", events: 3, blocked: 1 }] },
		codingAgents: { ...EMPTY_CODING_AGENTS, sessions: 9 },
		audit: { records: 1, changes: 1, access: 1, failedSignIns: 0, denied: 0, recentAccess: [{ at: "2026-09-01", actor: "alice@example.com", action: "read", target: "x" }] },
		retention: [{ source: "AI usage", days: 30 }],
	} as unknown as ComplianceOverview;

	it("keeps the totals and names nobody", () => {
		const shown = overviewForAuditor(full);
		expect(shown.dataProtection).toMatchObject({ events: 3, blocked: 1, topKinds: full.dataProtection.topKinds, topPeople: [] });
		expect(shown.codingAgents).toEqual(EMPTY_CODING_AGENTS);
		expect(shown.audit).toBeNull();
		expect(shown.retention).toEqual(full.retention);
		expect(JSON.stringify(shown)).not.toContain("alice@example.com");
	});
});
