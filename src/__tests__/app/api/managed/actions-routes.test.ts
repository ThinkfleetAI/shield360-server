/**
 * @jest-environment node
 *
 * SHIELD: managed tiers — the action, playbook and response routes: only a
 * provider's staff under a Guard or Guard+ grant propose, and only under
 * Guard+ trigger a playbook; a provider can never approve, decline, undo or
 * manage playbooks (they never execute anything directly), nor can the
 * owner's "everything" make an organisation member a proposer; malformed
 * JSON and bad fields are 400; the organisation's approver runs it.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "staff_1", name: "Ana", email: "ana@shield360.ai" })) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/managed/targets", () => ({ currentGrantTier: jest.fn(async () => ({ id: "grant_1", providerKey: "shield360", tier: "guard", responseTargets: null })) }));
jest.mock("@/lib/managed/actions", () => ({
	listActions: jest.fn(async () => []),
	createActionRequest: jest.fn(async () => ({ id: "act_1", status: "pending" })),
	approveAction: jest.fn(async () => ({ id: "act_1", status: "executed" })),
	declineAction: jest.fn(async () => ({ id: "act_1", status: "declined" })),
	undoExecuted: jest.fn(async () => ({ id: "act_1", status: "undone" })),
}));
jest.mock("@/lib/managed/playbooks", () => ({
	listPlaybooks: jest.fn(async () => []),
	createPlaybook: jest.fn(async () => ({ id: "pb_1", status: "active" })),
	revokePlaybook: jest.fn(async () => ({ id: "pb_1", status: "revoked" })),
	triggerPlaybook: jest.fn(async () => ({ id: "act_2", status: "executed" })),
}));
jest.mock("@/lib/managed/findings", () => ({
	recordFirstResponse: jest.fn(async () => true),
	findingOf: jest.fn(async () => ({ id: "f1", due: { kind: "responded", minutes: 5, met: true } })),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		managedPlaybook: { findFirst: jest.fn(async () => ({ template: "block_address" })) },
		databaseConfig: { findMany: jest.fn(async () => [{ id: "db_a", environment: "production", project: { name: "Shop" } }]) },
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Actions from "@/app/api/managed/actions/route";
import * as Approve from "@/app/api/managed/actions/[id]/approve/route";
import * as Decline from "@/app/api/managed/actions/[id]/decline/route";
import * as Undo from "@/app/api/managed/actions/[id]/undo/route";
import * as Playbooks from "@/app/api/managed/playbooks/route";
import * as Playbook from "@/app/api/managed/playbooks/[id]/route";
import * as Trigger from "@/app/api/managed/playbooks/[id]/trigger/route";
import * as Respond from "@/app/api/managed/findings/[id]/respond/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { approveAction, createActionRequest, declineAction, undoExecuted } from "@/lib/managed/actions";
import { createPlaybook, revokePlaybook, triggerPlaybook } from "@/lib/managed/playbooks";
import { recordFirstResponse } from "@/lib/managed/findings";
import { currentGrantTier } from "@/lib/managed/targets";
import { PROVIDER_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";

class FullResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (permissions: string[], provider?: { ended: boolean }) =>
	mocked(currentPrincipal).mockResolvedValue({
		kind: "user",
		userId: provider ? "staff_1" : "admin_1",
		organisationId: "org_a",
		roleKey: provider ? "provider" : "x",
		permissions: new Set(permissions),
		organisationPermissions: new Set(permissions),
		...(provider ? { provider: { key: "shield360", grantId: "grant_1", expiresAt: null, ended: provider.ended } } : {}),
	});
const asProvider = (ended = false) => as(ended ? [] : PROVIDER_PERMISSIONS, { ended });
const req = (url: string, method: string, body?: string) => new Request(`http://localhost${url}`, { method, body, headers: { "Content-Type": "application/json" } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const res = (r: unknown) => r as FullResponse;
const proposal = JSON.stringify({ findingId: "f1", kind: "block_address", params: { address: "203.0.113.7" }, reason: "Credential stuffing" });

beforeEach(() => {
	jest.clearAllMocks();
	as(role("admin"));
});

describe("proposing an action", () => {
	it("is a provider's, under Guard or Guard+, and runs nothing", async () => {
		asProvider();
		expect(res(await Actions.POST(req("/api/managed/actions", "POST", proposal))).status).toBe(201);
		expect(createActionRequest).toHaveBeenCalledWith("org_a", expect.objectContaining({ userId: "staff_1", providerKey: "shield360", grantId: "grant_1" }), expect.objectContaining({ findingId: "f1" }));
		expect(approveAction).not.toHaveBeenCalled();
	});

	it("is refused on Watch, to an ended grant, to members and to the owner's everything", async () => {
		asProvider();
		mocked(currentGrantTier).mockResolvedValueOnce({ id: "grant_1", providerKey: "shield360", tier: "watch", responseTargets: null });
		expect(res(await Actions.POST(req("/api/managed/actions", "POST", proposal))).status).toBe(403);
		asProvider(true);
		expect(res(await Actions.POST(req("/api/managed/actions", "POST", proposal))).status).toBe(403);
		as(["*"]);
		expect(res(await Actions.POST(req("/api/managed/actions", "POST", proposal))).status).toBe(403);
		as(role("admin"));
		expect(res(await Actions.POST(req("/api/managed/actions", "POST", proposal))).status).toBe(403);
		expect(createActionRequest).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and bad fields with 400", async () => {
		asProvider();
		expect(res(await Actions.POST(req("/api/managed/actions", "POST", "{nope"))).status).toBe(400);
		expect(res(await Actions.POST(req("/api/managed/actions", "POST", JSON.stringify({ findingId: "f1", kind: "block_address", params: { address: "10.0.0.1" }, reason: "x" })))).status).toBe(400);
		expect(createActionRequest).not.toHaveBeenCalled();
	});

	it("lists for both sides and says who may do what", async () => {
		const own = (await res(await Actions.GET(req("/api/managed/actions", "GET"))).json()) as { data: Record<string, unknown> };
		expect(own.data).toMatchObject({ canApprove: true, canPropose: false, tier: "guard" });
		as(role("viewer"));
		expect(((await res(await Actions.GET(req("/api/managed/actions", "GET"))).json()) as { data: Record<string, unknown> }).data).toMatchObject({ canApprove: false });
		asProvider();
		expect(((await res(await Actions.GET(req("/api/managed/actions", "GET"))).json()) as { data: Record<string, unknown> }).data).toMatchObject({ canApprove: false, canPropose: true, canTrigger: false });
	});
});

describe("deciding and undoing", () => {
	it("is the organisation's approvers', with the request passed through to run as them", async () => {
		expect(res(await Approve.POST(req("/api/managed/actions/act_1/approve", "POST", JSON.stringify({ note: "go" })), ctx("act_1"))).status).toBe(200);
		expect(approveAction).toHaveBeenCalledWith("org_a", "act_1", "admin_1", "go", expect.objectContaining({ request: expect.anything() }));
		expect(res(await Approve.POST(req("/api/managed/actions/act_1/approve", "POST"), ctx("act_1"))).status).toBe(200);
		expect(res(await Decline.POST(req("/api/managed/actions/act_1/decline", "POST"), ctx("act_1"))).status).toBe(200);
		expect(res(await Undo.POST(req("/api/managed/actions/act_1/undo", "POST"), ctx("act_1"))).status).toBe(200);
		expect(undoExecuted).toHaveBeenCalledWith("org_a", "act_1", "admin_1", expect.anything());
	});

	it("is never a provider's: they cannot execute anything directly", async () => {
		asProvider();
		expect(res(await Approve.POST(req("/api/managed/actions/act_1/approve", "POST"), ctx("act_1"))).status).toBe(403);
		expect(res(await Decline.POST(req("/api/managed/actions/act_1/decline", "POST"), ctx("act_1"))).status).toBe(403);
		expect(res(await Undo.POST(req("/api/managed/actions/act_1/undo", "POST"), ctx("act_1"))).status).toBe(403);
		// Even a provider holding every permission is refused by the route itself.
		as(["*"], { ended: false });
		expect(res(await Approve.POST(req("/api/managed/actions/act_1/approve", "POST"), ctx("act_1"))).status).toBe(403);
		expect(approveAction).not.toHaveBeenCalled();
		expect(declineAction).not.toHaveBeenCalled();
		expect(undoExecuted).not.toHaveBeenCalled();
	});

	it("is refused to members without the permission, and to malformed input", async () => {
		as(role("viewer"));
		expect(res(await Approve.POST(req("/api/managed/actions/act_1/approve", "POST"), ctx("act_1"))).status).toBe(403);
		as(role("admin"));
		expect(res(await Approve.POST(req("/api/managed/actions/act_1/approve", "POST", "{nope"), ctx("act_1"))).status).toBe(400);
		expect(res(await Approve.POST(req("/api/managed/actions/x/approve", "POST"), ctx("a b"))).status).toBe(404);
		expect(approveAction).not.toHaveBeenCalled();
	});
});

describe("playbooks", () => {
	const body = JSON.stringify({ template: "block_address", databaseConfigId: "db_a" });

	it("are pre-approved and revoked by the organisation, never by a provider", async () => {
		expect(res(await Playbooks.POST(req("/api/managed/playbooks", "POST", body))).status).toBe(201);
		expect(createPlaybook).toHaveBeenCalledWith("org_a", "admin_1", expect.objectContaining({ template: "block_address", maxDurationMinutes: 1440 }));
		expect(res(await Playbook.DELETE(req("/api/managed/playbooks/pb_1", "DELETE"), ctx("pb_1"))).status).toBe(200);
		expect(revokePlaybook).toHaveBeenCalledWith("org_a", "pb_1", "admin_1");
		asProvider();
		expect(res(await Playbooks.POST(req("/api/managed/playbooks", "POST", body))).status).toBe(403);
		expect(res(await Playbook.DELETE(req("/api/managed/playbooks/pb_1", "DELETE"), ctx("pb_1"))).status).toBe(403);
		expect(createPlaybook).toHaveBeenCalledTimes(1);
		as(role("admin"));
		expect(res(await Playbooks.POST(req("/api/managed/playbooks", "POST", "{nope"))).status).toBe(400);
	});

	it("are triggered only by a provider's staff", async () => {
		const trigger = JSON.stringify({ params: { address: "203.0.113.9" }, reason: "Confirmed attack" });
		asProvider();
		expect(res(await Trigger.POST(req("/api/managed/playbooks/pb_1/trigger", "POST", trigger), ctx("pb_1"))).status).toBe(201);
		expect(triggerPlaybook).toHaveBeenCalledWith("org_a", "pb_1", expect.objectContaining({ providerKey: "shield360" }), expect.objectContaining({ params: { kind: "block_address", address: "203.0.113.9" } }), expect.anything());
		expect(res(await Trigger.POST(req("/api/managed/playbooks/pb_1/trigger", "POST", JSON.stringify({ params: { address: "10.0.0.1" }, reason: "x" })), ctx("pb_1"))).status).toBe(400);
		as(role("admin"));
		expect(res(await Trigger.POST(req("/api/managed/playbooks/pb_1/trigger", "POST", trigger), ctx("pb_1"))).status).toBe(403);
		expect(triggerPlaybook).toHaveBeenCalledTimes(1);
	});

	it("list the environments by name only, and who may manage or trigger", async () => {
		const out = (await res(await Playbooks.GET(req("/api/managed/playbooks", "GET"))).json()) as { data: Record<string, unknown> };
		expect(out.data).toMatchObject({ environments: [{ id: "db_a", name: "Shop / production" }], canManage: false, canTrigger: false });
		expect(JSON.stringify(out.data)).not.toMatch(/host|password|url/i);
	});
});

describe("a provider's first response", () => {
	it("is recorded for a provider only, and needs a note", async () => {
		asProvider();
		expect(res(await Respond.POST(req("/api/managed/findings/f1/respond", "POST", JSON.stringify({ note: "Looking now" })), ctx("f1"))).status).toBe(200);
		expect(recordFirstResponse).toHaveBeenCalledWith("org_a", "f1", "Looking now");
		expect(res(await Respond.POST(req("/api/managed/findings/f1/respond", "POST", JSON.stringify({ note: "" })), ctx("f1"))).status).toBe(400);
		as(role("admin"));
		expect(res(await Respond.POST(req("/api/managed/findings/f1/respond", "POST", JSON.stringify({ note: "x" })), ctx("f1"))).status).toBe(403);
		expect(recordFirstResponse).toHaveBeenCalledTimes(1);
	});
});
