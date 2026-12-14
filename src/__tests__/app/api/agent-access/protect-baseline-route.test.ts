/**
 * @jest-environment node
 *
 * SHIELD: Shield Protect — POST /api/agent-access/protect/baseline: the same
 * permission as editing action policies, the caller's own environment only,
 * and malformed input refused before anything is written.
 */
jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: jest.fn((_permission: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: jest.fn((handler: unknown) => handler) }));
jest.mock("@/app/api/agent-access/shared", () => ({
	adminContext: jest.fn(),
	// As shared.ts maps it; the real module reaches the session and auth.
	gatewayError: (error: { message: string; status?: number }) => Response.json({ err: error.message }, { status: error.status ?? 500 }),
}));
jest.mock("@/lib/platform/agent-gateway/protect/baseline", () => ({ applyBaseline: jest.fn() }));

import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { withAudit } from "@/lib/audit/route";
import { POST } from "@/app/api/agent-access/protect/baseline/route";
import { adminContext } from "@/app/api/agent-access/shared";
import { applyBaseline } from "@/lib/platform/agent-gateway/protect/baseline";
import { AgentGatewayError } from "@/lib/platform/agent-gateway/identity";

const context = adminContext as jest.Mock;
const apply = applyBaseline as jest.Mock;
const request = (body: string) => new Request("http://localhost/api/agent-access/protect/baseline", { method: "POST", body, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
	context.mockReset();
	apply.mockReset();
});

describe("POST /api/agent-access/protect/baseline", () => {
	it("needs the permission that edits action policies, with a neutral key, and is audited", () => {
		expect(withCurrentOrganisationPermission).toHaveBeenCalledWith("agent_access.write", expect.any(Function));
		expect(withAudit).toHaveBeenCalled();
	});

	it("applies to the caller's own environment, never one named in the body", async () => {
		context.mockResolvedValue({ tenantId: "cfg1", userId: "u1" });
		apply.mockResolvedValue({ created: [{ id: "bl_x" }], skipped: 0 });
		const res = await POST(request(JSON.stringify({ tenantId: "cfg_other" })));
		expect(res.status).toBe(201);
		expect(apply).toHaveBeenCalledWith("cfg1", "u1");
	});

	it("answers 200 when everything was already in place", async () => {
		context.mockResolvedValue({ tenantId: "cfg1", userId: "u1" });
		apply.mockResolvedValue({ created: [], skipped: 6 });
		expect((await POST(request("{}"))).status).toBe(200);
	});

	it("refuses malformed JSON and a body that is not an object with 400, writing nothing", async () => {
		context.mockResolvedValue({ tenantId: "cfg1", userId: "u1" });
		expect((await POST(request("{not json"))).status).toBe(400);
		expect((await POST(request("[]"))).status).toBe(400);
		expect((await POST(request("null"))).status).toBe(400);
		expect(apply).not.toHaveBeenCalled();
	});

	it("refuses a caller without an environment", async () => {
		context.mockResolvedValue({ denied: Response.json({ err: "Unauthorized" }, { status: 401 }) });
		expect((await POST(request("{}"))).status).toBe(401);
		expect(apply).not.toHaveBeenCalled();
	});

	it("maps the policy cap to its status", async () => {
		context.mockResolvedValue({ tenantId: "cfg1", userId: "u1" });
		apply.mockRejectedValue(new AgentGatewayError("full", 409));
		expect((await POST(request("{}"))).status).toBe(409);
	});
});
