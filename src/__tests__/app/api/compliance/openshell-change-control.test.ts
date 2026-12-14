/**
 * @jest-environment node
 */
// SHIELD: OpenShell enforcement under change control. Sandbox rules are
// enforcement settings: an invalid one is refused with 400, a change waiting
// for approval is never delivered, and the approved version is what the
// collector's signed bundle carries, naming that version. Uses the
// enforcement policy storage fixture and the real change-control routes.

const { createEnforcementDb } = require("../../../fixtures/enforcement-db");
let mockDb = createEnforcementDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
let principal: unknown = null;
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => principal),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "author", organisationId: "org-1" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => false),
	licenseAllowsChange: jest.fn(async () => ({ allowed: true })),
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	...jest.requireActual("@/lib/platform/collector/enrollment"),
	authenticateCollector: jest.fn(),
}));
jest.mock("@/lib/platform/governance/approved-models-policy", () => ({
	...jest.requireActual("@/lib/platform/governance/approved-models-policy"),
	getApprovedModelsPolicy: jest.fn(async () => ({ enabled: false, providers: [], models: [] })),
}));
jest.mock("@/lib/platform/collector/ai-endpoints-store", () => ({ getAiEndpoints: jest.fn(async () => []) }));
jest.mock("@/lib/platform/sequence-policies/store", () => ({ listPolicies: jest.fn(async () => []) }));

import { GET as ORG_GET, PUT as ORG_PUT } from "@/app/api/compliance/enforcement-policy/route";
import { PUT as CC_PUT } from "@/app/api/compliance/change-control/route";
import { POST as APPROVE } from "@/app/api/compliance/change-control/changes/[id]/approve/route";
import { GET as DEVICE_POLICY } from "@/app/api/collector/device/openshell/policy/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { DEFAULT_ENFORCEMENT_SETTINGS } from "@/lib/platform/collector/enforcement-settings";
import { bundleKey, verifyBundle } from "@/lib/platform/openshell/bundle";

const POLICY = ["policies.read", "policies.manage", "collector.read", "collector.policy"];
const APPROVER = [...POLICY, "policies.approve"];
const ADMIN = [...APPROVER, "organisation.manage"];
const TOKEN = "s360c_change-control-machine";
const as = (userId: string, permissions: string[]) => {
	principal = { kind: "user", userId, organisationId: "org-1", roleKey: "custom", permissions: new Set(permissions) };
};
const req = (path: string, method: string, body?: unknown, raw?: string, headers: Record<string, string> = {}) =>
	new Request(`http://localhost${path}`, {
		method,
		headers: { "content-type": "application/json", ...headers },
		body: method === "GET" ? undefined : raw ?? (body === undefined ? undefined : JSON.stringify(body)),
	});
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

const GITHUB_RULE = { name: "github", hosts: ["api.github.com"], ports: [443], protocol: "rest", access: "read-only", binaries: ["/usr/bin/gh"], mode: "block" };

async function bundle() {
	const res = await DEVICE_POLICY(req("/api/collector/device/openshell/policy", "GET", undefined, undefined, { [COLLECTOR_TOKEN_HEADER]: TOKEN }));
	expect(res.status).toBe(200);
	const verified = verifyBundle(await res.json(), bundleKey({ token: TOKEN }));
	if (!verified.ok) throw new Error(`bundle refused: ${verified.reason}`);
	return verified.payload;
}

beforeEach(() => {
	jest.clearAllMocks();
	mockDb = createEnforcementDb();
	mockDb.addConfig({ id: "prod", environment: "production", createdAt: new Date(1), projectName: "Web" });
	for (const id of ["admin", "author", "approver"]) mockDb.addUser({ id, organisationId: "org-1" });
	mockDb.enforcementTarget.count = jest.fn(async () => 0);
	mockDb.openShellTarget = { findUnique: jest.fn(async () => ({ enabled: true, delivery: "global", sandboxes: [], gateway: "", updatedAt: new Date() })) };
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "author", databaseConfigId: "prod" }]);
	(authenticateCollector as jest.Mock).mockImplementation(async (token: string) =>
		token === TOKEN ? { id: "dev-1", databaseConfigId: "prod", hostname: "gw-host", kind: "machine", username: "" } : null
	);
});

it("refuses an invalid sandbox rule with 400 and saves nothing", async () => {
	as("author", POLICY);
	await ORG_GET(req("/api/compliance/enforcement-policy", "GET"));
	const bad = { ...DEFAULT_ENFORCEMENT_SETTINGS, sandboxEgress: [{ ...GITHUB_RULE, hosts: ["169.254.169.254"] }] };
	const res = await ORG_PUT(req("/api/compliance/enforcement-policy", "PUT", { settings: bad }));
	expect(res.status).toBe(400);
	expect((await res.json()).err).toContain("github");
	const paths = { ...DEFAULT_ENFORCEMENT_SETTINGS, sandboxPaths: { readOnly: ["/home/dev/.ssh"], readWrite: [] } };
	expect((await ORG_PUT(req("/api/compliance/enforcement-policy", "PUT", { settings: paths }))).status).toBe(400);
	expect(mockDb.enforcementPolicy.update).not.toHaveBeenCalled();
});

it("delivers only the approved version: a pending change is not in the bundle until it is approved", async () => {
	as("admin", ADMIN);
	expect((await CC_PUT(req("/api/compliance/change-control", "PUT", { requireApproval: true }))).status).toBe(200);
	as("author", POLICY);
	await ORG_GET(req("/api/compliance/enforcement-policy", "GET"));

	const before = await bundle();
	expect(before.policyYaml).not.toContain("api.github.com");
	expect(before.source.requireApproval).toBe(true);

	const submitted = await ORG_PUT(req("/api/compliance/enforcement-policy", "PUT", { settings: { ...DEFAULT_ENFORCEMENT_SETTINGS, sandboxEgress: [GITHUB_RULE] }, changeComment: "Let agents read GitHub" }));
	expect(submitted.status).toBe(202);
	const pendingId = (await submitted.json()).pendingChange.id;

	// Waiting for approval: the collector still gets the policy as applied.
	const pending = await bundle();
	expect(pending.policyHash).toBe(before.policyHash);
	expect(pending.policyYaml).not.toContain("api.github.com");

	as("approver", APPROVER);
	expect((await APPROVE(req(`/api/compliance/change-control/changes/${pendingId}/approve`, "POST", {}), ctx(pendingId))).status).toBe(200);

	const after = await bundle();
	expect(after.policyHash).not.toBe(before.policyHash);
	expect(after.policyYaml).toContain("shield360_egress_github");
	expect(after.policyYaml).toContain("api.github.com");
	expect(after.delivery).toEqual({ mode: "global", sandboxes: [], gateway: "" });
	// The bundle names the version it was translated from: the approved one.
	const approved = mockDb.state.versions.filter((v: { scopeKey: string }) => v.scopeKey === "organisation").at(-1);
	expect(approved).toMatchObject({ source: "approval", approvedByUserId: "approver" });
	expect(after.source.organisationVersion).toBe(approved.version);
});
