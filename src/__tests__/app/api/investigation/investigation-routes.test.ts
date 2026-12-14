/**
 * @jest-environment node
 *
 * SHIELD: /api/investigation/<source>/<id>[/edits] — each record type is read
 * under its own read permission and edited under its own manage permission;
 * reads are scoped to the caller's organization, project or environment (a
 * record from elsewhere is 404); malformed JSON, unknown sections and
 * over-long text are 400; a provider's staff member never edits (403) and
 * reads without an export; a read-only organization is refused; an edit is
 * stored in the record's scope and audited without its text.
 */
const mockPrisma = {
	alertEvent: { findFirst: jest.fn(), findMany: jest.fn() },
	auditEvent: { findMany: jest.fn() },
	investigationEdit: { findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
};
const mockAlertScope = jest.fn();
const mockPrincipal = jest.fn();
const mockReadOnly = jest.fn();
const mockAudit = jest.fn();
const mockManagedCaller = jest.fn();
const mockFindingOf = jest.fn();
const mockSession = jest.fn();
const mockGetCase = jest.fn();

jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockPrisma; } }));
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (key: string, handler: (...a: unknown[]) => unknown) => Object.assign((...a: unknown[]) => handler(...a), { accessKey: key }),
}));
jest.mock("@/lib/audit/route", () => ({
	recordAuditEvent: (...a: unknown[]) => mockAudit(...a),
	withAccessLog: (_action: string, handler: unknown) => handler,
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: (...a: unknown[]) => mockReadOnly(...a) }));
jest.mock("@/lib/alerts/scope", () => {
	class AlertError extends Error {
		constructor(
			message: string,
			readonly status = 400
		) {
			super(message);
		}
	}
	return { AlertError, alertScope: (...a: unknown[]) => mockAlertScope(...a) };
});
jest.mock("@/lib/alerts/service", () => ({
	toAlertView: (row: Record<string, unknown>) => ({ ...row, attributes: row.attributes ?? {}, firedAt: "2026-12-01T00:00:00.000Z", lastSeenAt: "2026-12-01T00:00:00.000Z", resolvedAt: null, acknowledgedAt: null, acknowledgedByEmail: null, deliveries: { sent: 0, pending: 0, failed: 0 } }),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => mockPrincipal(...a),
	allows: (grants: Set<string>, key: string) => grants.has(key),
	allowsOrganisationWide: (p: { permissions: Set<string> }, key: string) => p.permissions.has(key),
}));
jest.mock("@/lib/platform/governance/user-names", () => ({ userNames: async () => ({}) }));
jest.mock("@/lib/managed/route", () => ({ managedCaller: (...a: unknown[]) => mockManagedCaller(...a) }));
jest.mock("@/lib/managed/findings", () => ({ findingOf: (...a: unknown[]) => mockFindingOf(...a) }));
jest.mock("@/lib/managed/actions", () => ({ listActions: async () => [] }));
jest.mock("@/lib/incidents/store", () => ({ incidentDetail: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: () => mockSession() }));
jest.mock("@/lib/platform/cases/records", () => ({ getCase: (...a: unknown[]) => mockGetCase(...a) }));
jest.mock("@/lib/platform/analyst/case-investigation/view", () => ({ caseInvestigationView: async () => null }));
jest.mock("@/lib/platform/analyst/case-investigation/attack-story/view", () => ({ attackStoryView: async () => null }));
jest.mock("@/lib/platform/edge/block-address", () => ({ canSeeClientIps: async () => false }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn() }));
jest.mock("@/lib/platform/capture/store", () => ({ capturePolicyFor: jest.fn() }));
jest.mock("@/lib/platform/sequence-policies/scope", () => ({ PolicyError: class extends Error {}, policyScope: jest.fn() }));
jest.mock("@/lib/security/event-replay/read", () => ({ readSecurityEvent: jest.fn(), readSecurityEventReplay: jest.fn() }));

import { GET as alertGET } from "@/app/api/investigation/alert/[id]/route";
import { PUT as alertPUT } from "@/app/api/investigation/alert/[id]/edits/route";
import { GET as incidentGET } from "@/app/api/investigation/incident/[id]/route";
import { PUT as incidentPUT } from "@/app/api/investigation/incident/[id]/edits/route";
import { GET as caseGET } from "@/app/api/investigation/case/[id]/route";
import { PUT as casePUT } from "@/app/api/investigation/case/[id]/edits/route";
import { PUT as detectionPUT } from "@/app/api/investigation/detection/[id]/edits/route";
import { GET as findingGET } from "@/app/api/investigation/managed_finding/[id]/route";
import { PUT as findingPUT } from "@/app/api/investigation/managed_finding/[id]/edits/route";

const call = (handler: unknown, request: Request, id: string) => (handler as (r: Request, c: unknown) => Promise<Response>)(request, { params: Promise.resolve({ id }) });
const put = (body: string) => new Request("http://x/api/investigation/x/edits", { method: "PUT", body });
const ALERT_ROW = { id: "alert1", organisationId: "org1", projectId: "p1", kind: "custom", severity: "warning", status: "firing", title: "Custom", body: null, link: null, ruleId: null, occurrences: 1, value: null, attributes: {}, analystFindingId: null, deliveries: [] };
const SCOPE = { organisationId: "org1", projectId: "p1", databaseConfigId: "cfg1", userId: "u1", canManage: true };
const person = (perms: string[], extra: object = {}) => ({ kind: "user", userId: "u1", organisationId: "org1", roleKey: "member", permissions: new Set(perms), ...extra });

beforeEach(() => {
	jest.clearAllMocks();
	mockReadOnly.mockResolvedValue(null);
	mockAlertScope.mockResolvedValue(SCOPE);
	mockPrincipal.mockResolvedValue(person(["alerts.read", "alerts.manage"]));
	mockPrisma.alertEvent.findFirst.mockResolvedValue(ALERT_ROW);
	mockPrisma.auditEvent.findMany.mockResolvedValue([]);
	mockPrisma.investigationEdit.findMany.mockResolvedValue([]);
	mockPrisma.investigationEdit.findUnique.mockResolvedValue(null);
	mockPrisma.investigationEdit.upsert.mockResolvedValue({});
	mockPrisma.investigationEdit.deleteMany.mockResolvedValue({ count: 1 });
});

it("checks each record type's own permissions", () => {
	const keys = (h: unknown) => (h as { accessKey?: string }).accessKey;
	expect([alertGET, alertPUT, incidentGET, incidentPUT, caseGET, casePUT, findingGET, findingPUT, detectionPUT].map(keys)).toEqual([
		"alerts.read",
		"alerts.manage",
		"alerts.read",
		"alerts.manage",
		"cases.read",
		"cases.manage",
		"managed_findings.read",
		"managed_findings.manage",
		"cases.manage",
	]);
});

describe("reading", () => {
	it("reads the alert in the caller's organization and project only", async () => {
		const res = await call(alertGET, new Request("http://x"), "alert1");
		expect(res.status).toBe(200);
		const where = mockPrisma.alertEvent.findFirst.mock.calls[0][0].where;
		expect(where).toEqual({ id: "alert1", organisationId: "org1", OR: [{ projectId: "p1" }, { projectId: null }] });
		const { data } = await res.json();
		expect(data).toEqual(expect.objectContaining({ source: "alert", id: "alert1", canEdit: true, viewer: { provider: false } }));
		expect(data.template.what.text).toBe("Custom");
		expect(mockPrisma.auditEvent.findMany.mock.calls[0][0].where).toEqual(expect.objectContaining({ organisationId: "org1", targetId: { in: ["alert1"] } }));
	});

	it("answers 404 for an alert from elsewhere and for a malformed id", async () => {
		mockPrisma.alertEvent.findFirst.mockResolvedValue(null);
		expect((await call(alertGET, new Request("http://x"), "alert1")).status).toBe(404);
		expect((await call(alertGET, new Request("http://x"), "../etc")).status).toBe(404);
	});

	it("applies nothing it does not own: edits are read in the record's scope", async () => {
		await call(alertGET, new Request("http://x"), "alert1");
		expect(mockPrisma.investigationEdit.findMany.mock.calls[0][0].where).toEqual({ organisationId: "org1", sourceType: "alert", recordId: "alert1", projectId: "p1" });
	});

	it("lets a provider read a managed finding, without editing or exporting", async () => {
		mockManagedCaller.mockResolvedValue([null, person(["managed_findings.read", "managed_findings.manage"], { provider: { key: "acme", grantId: "g1", expiresAt: null, ended: false } })]);
		mockFindingOf.mockResolvedValue({
			id: "f1",
			providerKey: "acme",
			providerName: "Acme",
			authorName: "Sam",
			severity: "high",
			category: "agents",
			title: "T",
			summary: "S",
			recommendation: null,
			databaseConfigId: null,
			refs: { alerts: [], cases: [], analystFindings: [] },
			status: "open",
			statusNote: null,
			statusChangedAt: null,
			createdAt: "2026-12-01T00:00:00.000Z",
			targetMinutes: null,
			targetBusinessHours: false,
			dueAt: null,
			firstResponseAt: null,
			responseNote: null,
			resolvedAt: null,
			due: { kind: "none" },
		});
		const res = await call(findingGET, new Request("http://x"), "f1");
		const { data } = await res.json();
		expect(mockFindingOf).toHaveBeenCalledWith("org1", "f1");
		expect(data.canEdit).toBe(false);
		expect(data.viewer).toEqual({ provider: true });
	});

	it("answers 404 for another organization's finding", async () => {
		mockManagedCaller.mockResolvedValue([null, person(["managed_findings.read"])]);
		mockFindingOf.mockResolvedValue(null);
		expect((await call(findingGET, new Request("http://x"), "f1")).status).toBe(404);
	});

	it("reads a case in the caller's environment only", async () => {
		mockPrincipal.mockResolvedValue(person(["cases.read"]));
		mockSession.mockResolvedValue([null, { databaseConfigId: "cfg1", userId: "u1" }]);
		mockGetCase.mockResolvedValue(null);
		const res = await call(caseGET, new Request("http://x"), "case00000000000000000000001");
		expect(res.status).toBe(404);
		expect(mockGetCase).toHaveBeenCalledWith("cfg1", "case00000000000000000000001");
	});
});

describe("editing", () => {
	it.each([
		["malformed JSON", "{oops"],
		["an unknown section", JSON.stringify({ field: "next", value: "x" })],
		["text that is not a string", JSON.stringify({ field: "what", value: 1 })],
		["text that is too long", JSON.stringify({ field: "what", value: "x".repeat(4001) })],
	])("refuses %s with 400", async (_what, body) => {
		expect((await call(alertPUT, put(body), "alert1")).status).toBe(400);
		expect(mockPrisma.investigationEdit.upsert).not.toHaveBeenCalled();
	});

	it("refuses a read-only organization", async () => {
		mockReadOnly.mockResolvedValue(Response.json({ err: "read only" }, { status: 403 }));
		expect((await call(alertPUT, put(JSON.stringify({ field: "what", value: "x" })), "alert1")).status).toBe(403);
		expect(mockPrisma.investigationEdit.upsert).not.toHaveBeenCalled();
	});

	it("refuses a provider's staff member", async () => {
		mockPrincipal.mockResolvedValue(person(["alerts.manage"], { provider: { key: "acme", grantId: "g1", expiresAt: null, ended: false } }));
		expect((await call(alertPUT, put(JSON.stringify({ field: "what", value: "x" })), "alert1")).status).toBe(403);
		expect(mockPrisma.investigationEdit.upsert).not.toHaveBeenCalled();
	});

	it("refuses a provider editing a managed finding", async () => {
		mockPrincipal.mockResolvedValue(person(["managed_findings.manage"], { provider: { key: "acme", grantId: "g1", expiresAt: null, ended: false } }));
		expect((await call(findingPUT, put(JSON.stringify({ field: "what", value: "x" })), "f1")).status).toBe(403);
		expect(mockFindingOf).not.toHaveBeenCalled();
	});

	it("refuses a caller who cannot manage the record type in this scope", async () => {
		mockAlertScope.mockResolvedValue({ ...SCOPE, canManage: false });
		expect((await call(alertPUT, put(JSON.stringify({ field: "what", value: "x" })), "alert1")).status).toBe(403);
	});

	it("answers 404 for a record from elsewhere and writes nothing", async () => {
		mockPrisma.alertEvent.findFirst.mockResolvedValue(null);
		expect((await call(alertPUT, put(JSON.stringify({ field: "what", value: "x" })), "alert1")).status).toBe(404);
		expect(mockPrisma.investigationEdit.upsert).not.toHaveBeenCalled();
	});

	it("saves the edit in the record's scope and audits it without the text", async () => {
		const res = await call(alertPUT, put(JSON.stringify({ field: "why", value: "Seen during the Tuesday change window" })), "alert1");
		expect(res.status).toBe(200);
		expect(mockPrisma.investigationEdit.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { organisationId_sourceType_recordId_field: { organisationId: "org1", sourceType: "alert", recordId: "alert1", field: "why" } },
				create: expect.objectContaining({ projectId: "p1", value: "Seen during the Tuesday change window", editedByUserId: "u1" }),
			})
		);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "investigation.edit", targetType: "alert", targetId: "alert1", metadata: expect.objectContaining({ field: "why", cleared: false }) }));
		expect(JSON.stringify(mockAudit.mock.calls)).not.toContain("Tuesday");
	});

	it("clears an edit with an empty value", async () => {
		await call(alertPUT, put(JSON.stringify({ field: "why", value: "" })), "alert1");
		expect(mockPrisma.investigationEdit.deleteMany).toHaveBeenCalledWith({ where: { organisationId: "org1", sourceType: "alert", recordId: "alert1", projectId: "p1", field: "why" } });
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ cleared: true }) }));
	});

	it("never overwrites another scope's row under the same id", async () => {
		mockPrisma.investigationEdit.findUnique.mockResolvedValue({ value: "old", projectId: "p2", databaseConfigId: null });
		await call(alertPUT, put(JSON.stringify({ field: "why", value: "new" })), "alert1");
		expect(mockPrisma.investigationEdit.upsert).not.toHaveBeenCalled();
		expect(mockAudit).not.toHaveBeenCalled();
	});
});
