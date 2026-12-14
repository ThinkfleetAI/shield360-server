/**
 * @jest-environment node
 *
 * SHIELD: every controller route the dashboard calls checks a controller
 * permission (security assessment 2026-11, follow-up). Reading the inventory
 * needs controller.read; turning a workload's agent on or off needs
 * controller.operate, as instrument, start, stop and restart already did.
 * These four used to need only a session, so a Viewer, an Auditor or a
 * provider's staff could change instrumentation.
 */

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "u1" })) }));
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({
	refuseMissingModule: jest.fn(async () => null),
	withModuleAccess: (handler: unknown) => handler,
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "u1", organisationId: "org" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/edition", () => ({
	...jest.requireActual("@/lib/edition"),
	getShield360Edition: jest.fn(() => "enterprise"),
}));

const applyOperation = jest.fn(async () => Response.json({ status: "queued" }));
jest.mock("@/lib/platform/controller/features", () => ({
	getFeatureHandler: jest.fn(() => ({ applyOperation })),
}));
jest.mock("@/lib/platform/controller", () => ({
	getControllerInstances: jest.fn(async () => ({ data: [] })),
	getControllerInstanceById: jest.fn(async () => ({ data: [{ instance_id: "c1" }] })),
	getDiscoveredServices: jest.fn(async () => ({ data: [] })),
}));

import * as Agent from "@/app/api/controller/catalog/[id]/agent-instrument/route";
import * as Catalog from "@/app/api/controller/catalog/route";
import * as Instances from "@/app/api/controller/instances/route";
import * as Instance from "@/app/api/controller/instances/[id]/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { getControllerInstanceById, getControllerInstances, getDiscoveredServices } from "@/lib/platform/controller";

function req(method: string, body?: unknown) {
	const request = {
		method,
		url: "https://app.shield360.ai/api/controller/catalog?x=1",
		headers: { get: () => null },
		json: async () => body ?? {},
		clone: () => request,
	};
	return request as unknown as Request;
}
const ctx = { params: Promise.resolve({ id: "svc-1" }) };
const as = (permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org", roleKey: "custom", permissions: new Set(permissions) });

const reads = () => [
	(Catalog.GET as any)(req("GET"), {}),
	(Instances.GET as any)(req("GET"), {}),
	(Instance.GET as any)(req("GET"), ctx),
	(Agent.GET as any)(req("GET"), ctx),
];
const changes = () => [(Agent.POST as any)(req("POST", {}), ctx), (Agent.DELETE as any)(req("DELETE"), ctx)];

beforeEach(() => jest.clearAllMocks());

it("refuses somebody with no controller permission, without reading or acting", async () => {
	as(["metrics.read"]);
	for (const res of await Promise.all([...reads(), ...changes()])) expect(res.status).toBe(403);
	expect(getDiscoveredServices).not.toHaveBeenCalled();
	expect(getControllerInstances).not.toHaveBeenCalled();
	expect(getControllerInstanceById).not.toHaveBeenCalled();
	expect(applyOperation).not.toHaveBeenCalled();
});

it("lets controller.read see the inventory, but not turn an agent on or off", async () => {
	as(["controller.read"]);
	for (const res of await Promise.all(reads())) expect(res.status).toBe(200);
	for (const res of await Promise.all(changes())) expect(res.status).toBe(403);
	expect(applyOperation).toHaveBeenCalledTimes(1);
	expect(applyOperation).toHaveBeenCalledWith("svc-1", "status", {});
});

it("lets controller.operate turn an agent on and off", async () => {
	as(["controller.read", "controller.operate"]);
	for (const res of await Promise.all(changes())) expect(res.status).toBe(200);
	expect(applyOperation).toHaveBeenCalledWith("svc-1", "enable", {});
	expect(applyOperation).toHaveBeenCalledWith("svc-1", "disable", {});
});
