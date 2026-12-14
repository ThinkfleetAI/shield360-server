/**
 * @jest-environment node
 */

// SHIELD: licensing — the routes that were once known gaps are refused while
// a self-hosted licence is read-only, and work again once changes are allowed.

jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => true),
	licenseAllowsChange: jest.fn(async () => ({ allowed: false, reason: "read_only" })),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({})),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/organisation", () => ({
	createOrganisation: jest.fn(async () => ({ id: "org-new" })),
	getOrganisationsByUser: jest.fn(async () => []),
	inviteUserToOrganisation: jest.fn(async () => ({ ok: true })),
	removeUserFromOrganisation: jest.fn(async () => ({ ok: true })),
	updateMemberRole: jest.fn(async () => ({ ok: true })),
}));

import { POST as CREATE_ORGANISATION } from "@/app/api/organisation/route";
import { DELETE as REMOVE_MEMBER, PATCH as CHANGE_ROLE } from "@/app/api/organisation/[id]/members/[userId]/route";
import { LICENSE_READ_ONLY_CODE } from "@/lib/licensing/enforcement";
import { licenseAllowsChange } from "@/lib/licensing/status";
import { createOrganisation, removeUserFromOrganisation, updateMemberRole } from "@/lib/organisation";

const allows = licenseAllowsChange as jest.Mock;
const json = (path: string, method: string, body: unknown) =>
	new Request(`http://x${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const memberContext = { params: Promise.resolve({ id: "org-1", userId: "u2" }) };

beforeEach(() => {
	jest.clearAllMocks();
	allows.mockResolvedValue({ allowed: false, reason: "read_only" });
});

describe("while read-only", () => {
	it("refuses creating an organization", async () => {
		const res = await (CREATE_ORGANISATION as any)(json("/api/organisation", "POST", { name: "New" }), {});
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe(LICENSE_READ_ONLY_CODE);
		expect(createOrganisation).not.toHaveBeenCalled();
	});

	it("refuses changing a member's role and removing a member", async () => {
		const patch = await CHANGE_ROLE(json("/api/organisation/org-1/members/u2", "PATCH", { role: "admin" }), memberContext);
		expect(patch.status).toBe(403);
		const del = await REMOVE_MEMBER(new Request("http://x/api/organisation/org-1/members/u2", { method: "DELETE" }), memberContext);
		expect(del.status).toBe(403);
		expect(updateMemberRole).not.toHaveBeenCalled();
		expect(removeUserFromOrganisation).not.toHaveBeenCalled();
	});
});

describe("while changes are allowed", () => {
	it("creates the organization", async () => {
		allows.mockResolvedValue({ allowed: true });
		const res = await (CREATE_ORGANISATION as any)(json("/api/organisation", "POST", { name: "New" }), {});
		expect(res.status).toBe(200);
		expect(createOrganisation).toHaveBeenCalledWith("New");
	});
});
