/**
 * @jest-environment node
 *
 * SHIELD: host agent — the routes people call. Each checks the route
 * permission, finds hosts only in the caller's current environment, refuses
 * malformed input, needs the containment permission to kill or quarantine
 * and to give automatic response more power, and audits every change.
 */
const mockRequireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (access: string, handler: (r: Request, c: unknown) => Promise<Response>, options?: unknown) => async (r: Request, c: unknown) => (await mockRequireRouteAccess(access, r, options)) ?? handler(r, c),
}));
const mockRecordAuditEvent = jest.fn(async () => undefined);
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, withAccessLog: (_a: string, h: unknown) => h, recordAuditEvent: (...a: unknown[]) => (mockRecordAuditEvent as any)(...a) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
let mockPrincipal: any;
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn(async () => mockPrincipal) }));
const mockPolicyScope = jest.fn();
jest.mock("@/lib/platform/sequence-policies/scope", () => {
	class PolicyError extends Error {
		constructor(
			message: string,
			public status: number
		) {
			super(message);
		}
	}
	return { PolicyError, policyScope: (...a: unknown[]) => mockPolicyScope(...a) };
});
const mockStore = {
	getHost: jest.fn(),
	getDetection: jest.fn(),
	requestAction: jest.fn(async () => ({ id: "act1", kind: "freeze", status: "pending" })),
	requestUndo: jest.fn(async () => ({ id: "act2", kind: "undo", status: "pending" })),
	resolveDetection: jest.fn(async () => true),
	listHosts: jest.fn(async () => []),
	hostDetail: jest.fn(async () => ({ id: "h1" })),
	getHostSettings: jest.fn(),
	saveHostSettings: jest.fn(async (_o: string, _u: string, s: unknown) => s),
};
jest.mock("@/lib/platform/host-agent/store", () => new Proxy({}, { get: (_t, k: string) => (mockStore as Record<string, unknown>)[k] }));

import { POST as actions } from "@/app/api/host-agent/hosts/[id]/actions/route";
import { POST as undo } from "@/app/api/host-agent/hosts/[id]/actions/[actionId]/undo/route";
import { GET as detail } from "@/app/api/host-agent/hosts/[id]/route";
import { GET as list } from "@/app/api/host-agent/hosts/route";
import { POST as resolve } from "@/app/api/host-agent/detections/[id]/route";
import { PUT as putSettings } from "@/app/api/host-agent/settings/route";
import { DEFAULT_HOST_SETTINGS } from "@/lib/platform/host-agent/model";
import { routeContext } from "@/lib/next/route-params";

const CONTAIN = "agent_authorization.manage";
const req = (method: string, body?: unknown) => new Request("http://localhost/x", { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const host = { id: "h1", databaseConfigId: "db1", hostname: "web-1", pods: true };

beforeEach(() => {
	jest.clearAllMocks();
	mockRequireRouteAccess.mockResolvedValue(null);
	mockPrincipal = { userId: "u1", organisationId: "org1", permissions: new Set<string>(), auditor: false };
	mockPolicyScope.mockResolvedValue({ organisationId: "org1", projectId: "p1", databaseConfigId: "db1" });
	mockStore.getHost.mockImplementation(async (id: string, envs: string[]) => (id === "h1" && envs.includes("db1") ? host : null));
	mockStore.getHostSettings.mockResolvedValue({ ...DEFAULT_HOST_SETTINGS });
});

it("every route stops where the route permission says no", async () => {
	mockRequireRouteAccess.mockResolvedValue(new Response(null, { status: 403 }));
	expect((await list(req("GET"))).status).toBe(403);
	expect((await detail(req("GET"), routeContext({ params: { id: "h1" } }))).status).toBe(403);
	expect((await actions(req("POST", { kind: "freeze", pid: 4242 }), routeContext({ params: { id: "h1" } }))).status).toBe(403);
	expect((await putSettings(req("PUT", { mode: "auto" }))).status).toBe(403);
	expect(mockStore.requestAction).not.toHaveBeenCalled();
	expect(mockRequireRouteAccess.mock.calls.map((c) => c[0])).toEqual(["collector.read", "collector.read", "collector.manage", "collector.manage"]);
});

it("finds hosts only in the current environment", async () => {
	expect((await detail(req("GET"), routeContext({ params: { id: "h9" } }))).status).toBe(404);
	expect((await detail(req("GET"), routeContext({ params: { id: "../x" } }))).status).toBe(400);
	mockPolicyScope.mockResolvedValueOnce({ organisationId: "org1", projectId: "p2", databaseConfigId: "db2" });
	expect((await actions(req("POST", { kind: "freeze", pid: 4242 }), routeContext({ params: { id: "h1" } }))).status).toBe(404);
});

it("refuses malformed actions, private addresses, and kill without the containment permission", async () => {
	const ctx = routeContext({ params: { id: "h1" } });
	expect((await actions(req("POST", "{bad"), ctx)).status).toBe(400);
	expect((await actions(req("POST", { kind: "reboot" }), ctx)).status).toBe(400);
	expect((await actions(req("POST", { kind: "block_ip", address: "10.0.0.9" }), ctx)).status).toBe(400);
	expect((await actions(req("POST", { kind: "kill", pid: 4242 }), ctx)).status).toBe(403);
	expect((await actions(req("POST", { kind: "quarantine_pod", podUid: "1b2c3d4e-aaaa-bbbb-cccc-0123456789ab" }), ctx)).status).toBe(403);
	expect(mockStore.requestAction).not.toHaveBeenCalled();
	mockPrincipal.permissions = new Set([CONTAIN]);
	const res = await actions(req("POST", { kind: "kill", pid: 4242, start: 9, name: "xmrig" }), ctx);
	expect(res.status).toBe(201);
	expect(mockStore.requestAction).toHaveBeenCalledWith(host, expect.objectContaining({ kind: "kill", pid: 4242 }), "u1");
	expect(mockRecordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "host_agent.action.kill", targetId: "h1" }));
});

it("a detection must belong to the host", async () => {
	mockStore.getDetection.mockResolvedValueOnce({ id: "d1", hostAgentId: "other" });
	expect((await actions(req("POST", { kind: "freeze", pid: 4242, detectionId: "d1" }), routeContext({ params: { id: "h1" } }))).status).toBe(404);
});

it("undo and resolve are scoped and audited", async () => {
	expect((await undo(req("POST"), routeContext({ params: { id: "h1", actionId: "auto-freeze-20261120T120000-1" } }))).status).toBe(201);
	expect((await undo(req("POST"), routeContext({ params: { id: "h1", actionId: "a b" } }))).status).toBe(400);
	expect((await resolve(req("POST", { status: "maybe" }), routeContext({ params: { id: "d1" } }))).status).toBe(400);
	expect((await resolve(req("POST", { status: "resolved" }), routeContext({ params: { id: "d1" } }))).status).toBe(200);
	expect(mockStore.resolveDetection).toHaveBeenCalledWith("d1", ["db1"], "u1", "resolved");
	mockStore.resolveDetection.mockResolvedValueOnce(false);
	expect((await resolve(req("POST", { status: "resolved" }), routeContext({ params: { id: "d9" } }))).status).toBe(404);
});

it("turning automatic response on needs the containment permission", async () => {
	expect((await putSettings(req("PUT", { mode: "auto", actions: ["freeze"] }))).status).toBe(403);
	expect(mockStore.saveHostSettings).not.toHaveBeenCalled();
	expect((await putSettings(req("PUT", { honeypots: true, decoyPorts: [2222] }))).status).toBe(200);
	expect((await putSettings(req("PUT", { threshold: 7 }))).status).toBe(400);
	expect((await putSettings(req("PUT", "{"))).status).toBe(400);
	mockPrincipal.permissions = new Set([CONTAIN]);
	const res = await putSettings(req("PUT", { mode: "auto", actions: ["freeze"] }));
	expect(res.status).toBe(200);
	expect(mockRecordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "host_agent.settings.update" }));
});
