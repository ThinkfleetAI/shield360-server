/**
 * @jest-environment node
 */
// SHIELD: OpenShell enforcement — the routes as deployed (permission checks
// and the audit wrapper included): the environment's OpenShell target and
// preview, the signed bundle collectors fetch, and the delivery reports they
// send. Only the principal, the session, storage, the audit store and the
// licence are replaced.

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
jest.mock("@/lib/platform/collector/enforcement-store", () => ({ environmentOf: jest.fn() }));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	...jest.requireActual("@/lib/platform/collector/enrollment"),
	authenticateCollector: jest.fn(),
}));
jest.mock("@/lib/platform/change-control/settings", () => ({ checkChange: jest.fn() }));
jest.mock("@/lib/platform/openshell/store", () => ({
	...jest.requireActual("@/lib/platform/openshell/store"),
	getOpenShellTarget: jest.fn(),
	saveOpenShellTarget: jest.fn(),
	listDeliveries: jest.fn(async () => []),
	translateEnvironment: jest.fn(),
	recordDelivery: jest.fn(),
}));

import { GET, PUT } from "@/app/api/compliance/openshell/route";
import { GET as DEVICE_POLICY } from "@/app/api/collector/device/openshell/policy/route";
import { POST as DEVICE_STATUS } from "@/app/api/collector/device/openshell/status/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { environmentOf } from "@/lib/platform/collector/enforcement-store";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { checkChange } from "@/lib/platform/change-control/settings";
import { getOpenShellTarget, recordDelivery, saveOpenShellTarget, translateEnvironment } from "@/lib/platform/openshell/store";
import { DEFAULT_ENFORCEMENT_SETTINGS, effectiveSettings } from "@/lib/platform/collector/enforcement-settings";
import { translateToOpenShell } from "@/lib/platform/openshell/translate";
import { bundleKey, policyHashOf, verifyBundle } from "@/lib/platform/openshell/bundle";

let principal: unknown = null;
const member = (permissions: string[], organisationId = "org-1") => ({
	kind: "user",
	userId: "u1",
	organisationId,
	roleKey: "custom",
	permissions: new Set(permissions),
});
const ADMIN = ["policies.read", "policies.manage", "collector.read", "collector.policy"];
const TOKEN = "s360c_route-test-machine";

const CONFIGS: Record<string, { id: string; name: string; environment: string; project: { id: string; name: string; organisationId: string } }> = {
	stage: { id: "stage", name: "db", environment: "staging", project: { id: "p1", name: "Web", organisationId: "org-1" } },
	prod: { id: "prod", name: "db", environment: "production", project: { id: "p1", name: "Web", organisationId: "org-1" } },
	"other-org": { id: "other-org", name: "db", environment: "production", project: { id: "p9", name: "Theirs", organisationId: "org-2" } },
};

const translation = translateToOpenShell({
	settings: effectiveSettings({ ...DEFAULT_ENFORCEMENT_SETTINGS, "aiTools.default": "block", "aiTools.anthropic": "allow" }),
	approvedModels: { enabled: false, providers: [], models: [] },
	aiEndpoints: [],
	sequencePolicies: [],
	targets: 0,
});
const ENV = { translation, policyHash: policyHashOf(translation.yaml), source: { organisationVersion: 5, environmentVersion: 2, settingsHash: "a".repeat(64), requireApproval: true } };

const req = (path: string, method: string, body?: unknown, raw?: string, headers: Record<string, string> = {}) =>
	new Request(`http://localhost${path}`, {
		method,
		headers: { "content-type": "application/json", ...headers },
		body: method === "GET" ? undefined : raw ?? JSON.stringify(body),
	});
const PATH = "/api/compliance/openshell";
const audited = () => (writeAuditEvent as jest.Mock).mock.calls.map(([record]) => record);

let stored = { enabled: false, delivery: "sandboxes", sandboxes: [] as string[], gateway: "", updatedAt: null as Date | null };

beforeEach(() => {
	jest.clearAllMocks();
	principal = member(ADMIN);
	stored = { enabled: false, delivery: "sandboxes", sandboxes: [], gateway: "", updatedAt: null };
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "stage" }]);
	(environmentOf as jest.Mock).mockImplementation(async (id: string) => CONFIGS[id] ?? null);
	(getOpenShellTarget as jest.Mock).mockImplementation(async () => ({ ...stored, sandboxes: [...stored.sandboxes] }));
	(saveOpenShellTarget as jest.Mock).mockImplementation(async (_id: string, target: typeof stored) => {
		stored = { ...target, updatedAt: new Date() };
	});
	(translateEnvironment as jest.Mock).mockResolvedValue(ENV);
	(checkChange as jest.Mock).mockResolvedValue([null, { control: { requireApproval: true }, comment: "" }]);
	(authenticateCollector as jest.Mock).mockImplementation(async (token: string) =>
		token === TOKEN ? { id: "dev-1", databaseConfigId: "stage", hostname: "build-1", kind: "machine", username: "" } : null
	);
});

describe("GET /api/compliance/openshell", () => {
	it("shows the target, the translated policy with its report, and who may change it", async () => {
		principal = member(["policies.read"]);
		const res = await GET(req(PATH, "GET"));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ databaseConfigId: "stage", environment: "staging", target: { enabled: false, delivery: "sandboxes" }, canEdit: false });
		expect(body.preview.yaml).toContain("shield360_ai_anthropic");
		expect(body.preview.source).toMatchObject({ organisationVersion: 5, environmentVersion: 2, requireApproval: true });
		expect(body.preview.policyHash).toBe(ENV.policyHash);
		expect(translateEnvironment).toHaveBeenCalledWith("stage");
	});

	it("refuses someone without View agent policies", async () => {
		principal = member(["collector.read"]);
		expect((await GET(req(PATH, "GET"))).status).toBe(403);
	});

	it("refuses an environment of another organization", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "other-org" }]);
		expect((await GET(req(PATH, "GET"))).status).toBe(403);
		expect(translateEnvironment).not.toHaveBeenCalled();
	});
});

describe("PUT /api/compliance/openshell", () => {
	const enable = { target: { enabled: true, delivery: "global", gateway: "prod-gw" } };

	it.each([
		["only Manage agent policies", ["policies.read", "policies.manage"]],
		["only Change what is collected", ["policies.read", "collector.policy"]],
		["only View agent policies", ["policies.read"]],
	])("needs both change permissions: refuses %s", async (_label, permissions) => {
		principal = member(permissions);
		expect((await PUT(req(PATH, "PUT", enable))).status).toBe(403);
		expect(saveOpenShellTarget).not.toHaveBeenCalled();
	});

	it.each([
		["malformed JSON", undefined, "{nope"],
		["an array", [], undefined],
		["no target", {}, undefined],
		["an unknown field", { target: { enabled: true, endpoint: "https://gw" } }, undefined],
		["an unknown delivery", { target: { delivery: "everywhere" } }, undefined],
		["a bad sandbox name", { target: { sandboxes: ["bad name; rm -rf /"] } }, undefined],
		["a bad gateway name", { target: { gateway: "--gateway-endpoint=http://evil" } }, undefined],
		["enabled not a boolean", { target: { enabled: "yes" } }, undefined],
	])("returns 400 for %s and saves nothing", async (_label, body, raw) => {
		const res = await PUT(req(PATH, "PUT", body, raw));
		expect(res.status).toBe(400);
		expect(saveOpenShellTarget).not.toHaveBeenCalled();
	});

	it("refuses a body naming another environment, even of the same organization", async () => {
		const res = await PUT(req(PATH, "PUT", { ...enable, databaseConfigId: "prod" }));
		expect(res.status).toBe(403);
		expect(saveOpenShellTarget).not.toHaveBeenCalled();
	});

	it("refuses an environment of another organization", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "other-org" }]);
		expect((await PUT(req(PATH, "PUT", enable))).status).toBe(403);
		expect(saveOpenShellTarget).not.toHaveBeenCalled();
	});

	it("stops while a change freeze is in force", async () => {
		(checkChange as jest.Mock).mockResolvedValue([Response.json({ err: "frozen" }, { status: 423 }), null]);
		expect((await PUT(req(PATH, "PUT", enable))).status).toBe(423);
		expect(saveOpenShellTarget).not.toHaveBeenCalled();
	});

	it("saves only this environment's target and audits what changed", async () => {
		const res = await PUT(req(PATH, "PUT", { ...enable, databaseConfigId: "stage", changeComment: "roll out" }));
		expect(res.status).toBe(200);
		expect(saveOpenShellTarget).toHaveBeenCalledWith("stage", { enabled: true, delivery: "global", sandboxes: [], gateway: "prod-gw" }, "u1");
		expect(checkChange).toHaveBeenCalledWith("org-1", "u1", "roll out");
		const record = audited().find((r) => r.action === "compliance.openshell.target.update");
		expect(record).toBeTruthy();
		expect(record.targetId).toBe("stage");
		expect(record.metadata.changes).toEqual({
			enabled: { before: false, after: true },
			delivery: { before: "sandboxes", after: "global" },
			gateway: { before: "", after: "prod-gw" },
		});
		expect((await res.json()).target).toMatchObject({ enabled: true, delivery: "global" });
	});
});

describe("GET /api/collector/device/openshell/policy", () => {
	const fetchPolicy = (token?: string) => DEVICE_POLICY(req("/api/collector/device/openshell/policy", "GET", undefined, undefined, token ? { [COLLECTOR_TOKEN_HEADER]: token } : {}));

	it("refuses a missing or unknown token, and devices that are not collectors", async () => {
		expect((await fetchPolicy()).status).toBe(401);
		expect((await fetchPolicy("s360c_unknown")).status).toBe(401);
		(authenticateCollector as jest.Mock).mockResolvedValue({ id: "b1", databaseConfigId: "stage", hostname: "", kind: "browser", username: "a@b.c" });
		expect((await fetchPolicy(TOKEN)).status).toBe(403);
	});

	it("answers 204 while delivery is off, translating nothing", async () => {
		const res = await fetchPolicy(TOKEN);
		expect(res.status).toBe(204);
		expect(translateEnvironment).not.toHaveBeenCalled();
	});

	it("sends this machine a bundle signed for it, from its own environment", async () => {
		stored = { enabled: true, delivery: "sandboxes", sandboxes: ["agent-a"], gateway: "", updatedAt: null };
		const res = await fetchPolicy(TOKEN);
		expect(res.status).toBe(200);
		const bundle = await res.json();
		expect(translateEnvironment).toHaveBeenCalledWith("stage");
		const verified = verifyBundle(bundle, bundleKey({ token: TOKEN }));
		expect(verified.ok).toBe(true);
		if (!verified.ok) return;
		expect(verified.payload).toMatchObject({
			databaseConfigId: "stage",
			policyHash: ENV.policyHash,
			delivery: { mode: "sandboxes", sandboxes: ["agent-a"], gateway: "" },
			source: { organisationVersion: 5, environmentVersion: 2 },
		});
		expect(verifyBundle(bundle, bundleKey({ token: "s360c_another-machine" }))).toEqual({ ok: false, reason: "signature" });
		expect(JSON.stringify(bundle)).not.toContain(TOKEN);
	});
});

describe("POST /api/collector/device/openshell/status", () => {
	const send = (body?: unknown, raw?: string, token = TOKEN) =>
		DEVICE_STATUS(req("/api/collector/device/openshell/status", "POST", body, raw, { [COLLECTOR_TOKEN_HEADER]: token }));
	const report = {
		gateway: "",
		mode: "sandboxes",
		state: "failed",
		policyHash: "b".repeat(64),
		translatorVersion: "2026-10-23.1",
		organisationVersion: 5,
		environmentVersion: null,
		sandboxes: [{ name: "agent-a", state: "failed", error: "header Authorization: Bearer sk-live-0123456789abcdef refused" }],
		error: "OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwxyz0123456789 rejected",
		openshellVersion: "0.1.5",
		appliedAt: null,
	};

	it("refuses an unknown token and malformed reports", async () => {
		expect((await send(report, undefined, "s360c_unknown")).status).toBe(401);
		expect((await send(undefined, "{bad")).status).toBe(400);
		expect((await send({ ...report, state: "exploded" })).status).toBe(400);
		expect((await send({ ...report, policyHash: "not-a-hash" })).status).toBe(400);
		expect((await send({ ...report, gateway: "--gateway-endpoint=x" })).status).toBe(400);
		expect(recordDelivery).not.toHaveBeenCalled();
	});

	it("records the report with credentials scrubbed, and audits a change of outcome once", async () => {
		(recordDelivery as jest.Mock).mockResolvedValueOnce({ previous: null });
		expect((await send(report)).status).toBe(200);
		const [device, saved] = (recordDelivery as jest.Mock).mock.calls[0];
		expect(device).toMatchObject({ id: "dev-1", databaseConfigId: "stage" });
		expect(saved.error).not.toContain("sk-proj");
		expect(saved.sandboxes[0].error).not.toContain("sk-live");
		const records = audited().filter((r) => r.action === "compliance.openshell.delivery.failed");
		expect(records).toHaveLength(1);
		expect(JSON.stringify(records[0])).not.toMatch(/sk-(live|proj)/);

		(recordDelivery as jest.Mock).mockResolvedValueOnce({ previous: { state: "failed", policyHash: report.policyHash } });
		expect((await send(report)).status).toBe(200);
		expect(audited().filter((r) => r.action === "compliance.openshell.delivery.failed")).toHaveLength(1);
	});
});
