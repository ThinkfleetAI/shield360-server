/**
 * @jest-environment node
 */
// SHIELD: policy targeting — the group and person policy routes as deployed
// (permission checks and the audit wrapper included), change control over
// them, and the device policy a browser or a machine gets for the people on
// it. Only the signed-in principal, the session, storage, the audit store and
// the licence are replaced.

const { createEnforcementDb } = require("../../../fixtures/enforcement-db");
let mockDb = createEnforcementDb();
// SHIELD: collector protection — no rules, decoys off.
jest.mock("@/lib/platform/collector/protection-store", () => ({ getProtection: jest.fn(async () => ({ rules: [], canary: { enabled: false, presets: [], envPaths: [] }, updatedAt: null })) }));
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
	resolveActor: jest.fn(async () => ({ userId: "u1", organisationId: "org-1" })),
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
jest.mock("@/lib/platform/collector/policy", () => ({
	...jest.requireActual("@/lib/platform/collector/policy"),
	getGuardFingerprintKey: jest.fn(async () => "fingerprint-key"),
}));
jest.mock("@/lib/platform/sequence-policies/store", () => ({ devicePolicyPayload: jest.fn(async () => undefined) }));
jest.mock("@/lib/budgets/data-policy-service", () => ({ dataPolicySettingsFor: jest.fn(async () => null), resetDataPolicyCache: jest.fn() }));

import { DELETE as TARGET_DELETE, GET as TARGET_GET, PUT as TARGET_PUT } from "@/app/api/compliance/enforcement-policy/targets/route";
import { PUT as ORG_PUT } from "@/app/api/compliance/enforcement-policy/route";
import { PUT as CC_PUT } from "@/app/api/compliance/change-control/route";
import { POST as APPROVE } from "@/app/api/compliance/change-control/changes/[id]/approve/route";
import { GET as DEVICE_POLICY } from "@/app/api/collector/device/policy/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { DEFAULT_ENFORCEMENT_SETTINGS } from "@/lib/platform/collector/enforcement-settings";
import { resetTargetCache } from "@/lib/platform/collector/enforcement-target-store";

const POLICY = ["policies.read", "policies.manage", "collector.read", "collector.policy"];
const APPROVER = [...POLICY, "policies.approve"];
const ADMIN = [...APPROVER, "organisation.manage"];

const as = (userId: string, permissions: string[], organisationId = "org-1") => {
	principal = { kind: "user", userId, organisationId, roleKey: "custom", permissions: new Set(permissions) };
};
const PATH = "/api/compliance/enforcement-policy/targets";
const req = (method: string, body?: unknown, raw?: string) =>
	new Request(`http://localhost${PATH}`, {
		method,
		headers: { "content-type": "application/json" },
		body: method === "GET" ? undefined : raw ?? JSON.stringify(body),
	});
const audited = () => (writeAuditEvent as jest.Mock).mock.calls.map(([record]) => record);

/** The organisation blocks Claude for everyone; Engineering may use it. */
async function blockAnthropicForEveryone() {
	as("author", POLICY);
	const res = await ORG_PUT(
		new Request("http://localhost/api/compliance/enforcement-policy", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ settings: { ...DEFAULT_ENFORCEMENT_SETTINGS, "aiTools.anthropic": "block" } }),
		})
	);
	expect(res.status).toBe(200);
}

const device = async (collector: Record<string, unknown>, query = "") => {
	(authenticateCollector as jest.Mock).mockResolvedValue({ id: "d1", databaseConfigId: "prod", hostname: "h", ...collector });
	const res = await DEVICE_POLICY(new Request(`http://localhost/api/collector/device/policy${query}`, { headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }));
	expect(res.status).toBe(200);
	return res.json();
};

beforeEach(() => {
	jest.clearAllMocks();
	resetTargetCache();
	mockDb = createEnforcementDb();
	mockDb.addConfig({ id: "prod", environment: "production", createdAt: new Date(1), projectName: "Web" });
	mockDb.addConfig({ id: "other", organisationId: "org-2", createdAt: new Date(2) });
	for (const id of ["admin", "author", "approver"]) mockDb.addUser({ id });
	mockDb.addScimGroup({ id: "eng", displayName: "Engineering" });
	mockDb.addScimGroup({ id: "contractors", displayName: "Contractors" });
	mockDb.addScimGroup({ id: "theirs", displayName: "Their group", organisationId: "org-2" });
	mockDb.addScimUser({ id: "s1", userName: "jdoe@example.com", groups: ["eng"] });
	mockDb.addScimUser({ id: "s2", userName: "temp@example.com", groups: ["eng", "contractors"] });
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "author", databaseConfigId: "prod" }]);
	as("author", POLICY);
});

describe("GET targets", () => {
	it("lists targets and the directory's groups, and says who may change them", async () => {
		mockDb.addTarget({ kind: "group", targetKey: "eng", label: "Engineering", overrides: { "aiTools.anthropic": "allow" } });
		mockDb.addTarget({ kind: "group", targetKey: "gone", label: "Old group", overrides: { "aiTools.openai": "block" } });
		const res = await TARGET_GET(req("GET"));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.canEdit).toBe(true);
		expect(body.groups.map((g: { id: string }) => g.id)).toEqual(["contractors", "eng"]);
		expect(body.targets.find((t: { key: string }) => t.key === "eng")).toMatchObject({ kind: "group", label: "Engineering", missing: false, overrides: { "aiTools.anthropic": "allow" } });
		expect(body.targets.find((t: { key: string }) => t.key === "gone").missing).toBe(true);
	});

	it("lets a viewer read them but not change them, and refuses everyone else", async () => {
		as("viewer", ["policies.read"]);
		const res = await TARGET_GET(req("GET"));
		expect(res.status).toBe(200);
		expect((await res.json()).canEdit).toBe(false);
		as("nobody", ["collector.read"]);
		expect((await TARGET_GET(req("GET"))).status).toBe(403);
	});
});

describe("PUT a target", () => {
	it.each([
		["only Manage agent policies", ["policies.read", "policies.manage"]],
		["only Change what is collected", ["policies.read", "collector.policy"]],
	])("needs both permissions: refuses %s", async (_label, permissions) => {
		as("author", permissions);
		const res = await TARGET_PUT(req("PUT", { kind: "group", key: "eng", overrides: { "aiTools.anthropic": "allow" } }));
		expect(res.status).toBe(403);
		expect(mockDb.state.targets).toHaveLength(0);
	});

	it("refuses malformed JSON and a body that is not an object", async () => {
		expect((await TARGET_PUT(req("PUT", undefined, "{not json"))).status).toBe(400);
		expect((await TARGET_PUT(req("PUT", ["group"]))).status).toBe(400);
	});

	it("refuses an unknown kind, a person name that is not one, and a group of another organization", async () => {
		expect((await TARGET_PUT(req("PUT", { kind: "role", key: "x", overrides: {} }))).status).toBe(400);
		expect((await TARGET_PUT(req("PUT", { kind: "person", key: "two words", overrides: { "aiTools.openai": "block" } }))).status).toBe(400);
		expect((await TARGET_PUT(req("PUT", { kind: "group", key: "theirs", overrides: { "aiTools.openai": "block" } }))).status).toBe(404);
		expect((await TARGET_PUT(req("PUT", { kind: "group", key: "../eng", overrides: { "aiTools.openai": "block" } }))).status).toBe(404);
		expect(mockDb.state.targets).toHaveLength(0);
	});

	it("refuses a setting that only the organization or an environment may hold, naming it", async () => {
		const res = await TARGET_PUT(req("PUT", { kind: "group", key: "eng", overrides: { customAiHosts: [] } }));
		expect(res.status).toBe(400);
		expect((await res.json()).key).toBe("customAiHosts");
	});

	it("saves a group target under the directory's name, records a version and audits what changed", async () => {
		const res = await TARGET_PUT(req("PUT", { kind: "group", key: "eng", overrides: { "aiTools.anthropic": "allow" }, label: "ignored" }));
		expect(res.status).toBe(200);
		expect(mockDb.state.targets).toHaveLength(1);
		expect(mockDb.state.targets[0]).toMatchObject({ organisationId: "org-1", kind: "group", targetKey: "eng", label: "Engineering" });
		expect(mockDb.state.versions.at(-1)).toMatchObject({ scopeKey: "target:group:eng", databaseConfigId: null });
		expect(audited()).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					action: "compliance.enforcement_policy.target.update",
					targetType: "enforcement_target",
					targetId: "group:eng",
					metadata: expect.objectContaining({ changes: { "aiTools.anthropic": { before: null, after: "allow" } } }),
				}),
			])
		);
	});

	it("keys a person by their name lower-cased and keeps the name as entered", async () => {
		const res = await TARGET_PUT(req("PUT", { kind: "person", key: "JDoe@Example.com", overrides: { "aiTools.openai": "block" } }));
		expect(res.status).toBe(200);
		expect(mockDb.state.targets[0]).toMatchObject({ kind: "person", targetKey: "jdoe@example.com", label: "JDoe@Example.com" });
	});

	it("never writes to another organization, whatever the body says", async () => {
		await TARGET_PUT(req("PUT", { kind: "group", key: "eng", organisationId: "org-2", overrides: { "aiTools.anthropic": "allow" } }));
		expect(mockDb.state.targets.every((t: { organisationId: string }) => t.organisationId === "org-1")).toBe(true);
	});
});

describe("DELETE a target", () => {
	it("removes it, including a group that has left the directory", async () => {
		mockDb.addTarget({ kind: "group", targetKey: "gone", label: "Old group", overrides: { "aiTools.openai": "block" } });
		mockDb.addTarget({ kind: "person", targetKey: "jdoe", overrides: { "aiTools.openai": "block" } });
		expect((await TARGET_DELETE(req("DELETE", { kind: "group", key: "gone" }))).status).toBe(200);
		expect((await TARGET_DELETE(req("DELETE", { kind: "person", key: "JDoe" }))).status).toBe(200);
		expect(mockDb.state.targets).toHaveLength(0);
		expect(audited().map((r) => r.action)).toContain("compliance.enforcement_policy.target.delete");
	});
});

describe("change control", () => {
	beforeEach(async () => {
		as("admin", ADMIN);
		expect((await CC_PUT(new Request("http://localhost/api/compliance/change-control", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ requireApproval: true }) }))).status).toBe(200);
	});

	it("submits a target change for approval, and someone else applies exactly that", async () => {
		as("author", POLICY);
		const res = await TARGET_PUT(req("PUT", { kind: "group", key: "eng", overrides: { "aiTools.anthropic": "allow" } }));
		expect(res.status).toBe(202);
		const { pendingChange } = await res.json();
		expect(mockDb.state.targets).toHaveLength(0);
		expect(mockDb.state.pending[0]).toMatchObject({ targetType: "enforcement_target", targetId: "group:eng", title: "Engineering" });

		as("approver", APPROVER);
		const approved = await APPROVE(
			new Request(`http://localhost/api/compliance/change-control/changes/${pendingChange.id}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
			{ params: Promise.resolve({ id: pendingChange.id }) }
		);
		expect(approved.status).toBe(200);
		expect(mockDb.state.targets[0]).toMatchObject({ kind: "group", targetKey: "eng", label: "Engineering" });
		expect(JSON.parse(mockDb.state.targets[0].overrides)).toEqual({ "aiTools.anthropic": "allow" });
		expect(mockDb.state.versions.at(-1)).toMatchObject({ scopeKey: "target:group:eng", source: "approval", approvedByUserId: "approver" });
	});
});

describe("the device policy for the people on a device", () => {
	beforeEach(async () => {
		await blockAnthropicForEveryone();
		mockDb.addTarget({ kind: "group", targetKey: "eng", label: "Engineering", overrides: { "aiTools.anthropic": "allow" } });
		mockDb.addTarget({ kind: "group", targetKey: "contractors", label: "Contractors", overrides: { "aiTools.anthropic": "block", aiWarnOverride: false } });
		resetTargetCache();
	});

	it("gives a browser its enrolled person's policy, and ignores any name in the request", async () => {
		const jdoe = await device({ kind: "browser", username: "jdoe@example.com" }, "?users=temp@example.com");
		expect(jdoe.aiTools.anthropic).toBe("allow");
		const temp = await device({ kind: "browser", username: "temp@example.com" });
		expect(temp.aiTools.anthropic).toBe("block");
		expect(temp.aiWarnOverride).toBe(false);
	});

	it("matches a machine account to the directory by a unique local part or a company AI account", async () => {
		expect((await device({ kind: "machine", username: "" }, "?users=jdoe")).aiTools.anthropic).toBe("allow");
		mockDb.addAccountIdentity({ databaseConfigId: "prod", userName: "j.doe.laptop", identifierFull: "JDoe@example.com" });
		expect((await device({ kind: "machine", username: "" }, "?users=j.doe.laptop")).aiTools.anthropic).toBe("allow");
		// A personal or masked reading is no link to the directory.
		mockDb.addAccountIdentity({ databaseConfigId: "prod", userName: "other", identifierFull: "jdoe@example.com", accountKind: "personal" });
		expect((await device({ kind: "machine", username: "" }, "?users=other")).aiTools.anthropic).toBe("block");
	});

	it("falls back to the account a machine enrolled as when it names nobody", async () => {
		expect((await device({ kind: "machine", username: "jdoe" })).aiTools.anthropic).toBe("allow");
	});

	it("gives a shared machine the strictest of the people signed in", async () => {
		const shared = await device({ kind: "machine", username: "" }, "?users=jdoe,somebody");
		expect(shared.aiTools.anthropic).toBe("block");
	});

	it("does not resolve a local part that names two people", async () => {
		mockDb.addScimUser({ id: "s3", userName: "jdoe@other.example", groups: [] });
		expect((await device({ kind: "machine", username: "" }, "?users=jdoe")).aiTools.anthropic).toBe("block");
	});

	it("lets a person's own target win over their groups", async () => {
		mockDb.addTarget({ kind: "person", targetKey: "temp@example.com", overrides: { "aiTools.anthropic": "allow" } });
		resetTargetCache();
		expect((await device({ kind: "browser", username: "temp@example.com" })).aiTools.anthropic).toBe("allow");
	});

	it("keeps the environment's policy for the AI proxy, and the same answer as before for untargeted people", async () => {
		const proxy = await device({ kind: "proxy", username: "jdoe@example.com" });
		expect(proxy.aiTools.anthropic).toBe("block");
		const untargeted = await device({ kind: "browser", username: "nobody@example.com" });
		const unnamed = await device({ kind: "browser", username: "" });
		expect(untargeted.version).toBe(unnamed.version);
		expect(untargeted.aiTools).toEqual(unnamed.aiTools);
	});

	it("fails the request when targets cannot be read, so the device keeps what it had", async () => {
		resetTargetCache();
		mockDb.enforcementTarget.findMany.mockImplementationOnce(() => Promise.reject(new Error("down")));
		(authenticateCollector as jest.Mock).mockResolvedValue({ id: "d1", databaseConfigId: "prod", hostname: "h", kind: "browser", username: "jdoe@example.com" });
		const res = await DEVICE_POLICY(new Request("http://localhost/api/collector/device/policy", { headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }));
		expect(res.status).toBe(500);
	});
});
