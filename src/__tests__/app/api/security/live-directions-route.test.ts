/**
 * @jest-environment node
 *
 * SHIELD: one Live view — /api/security/live/directions answers which
 * directions the caller may open, with the same checks the data routes make.
 */
const mockRequire = jest.fn();
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: (...args: unknown[]) => mockRequire(...args) }));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn() }));

import { GET } from "@/app/api/security/live/directions/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { LIVE_DIRECTION_ACCESS } from "@/lib/security/live/directions-access";

const principal = currentPrincipal as jest.Mock;
const call = () => GET(new Request("http://localhost/api/security/live/directions"));
const grant = (...keys: string[]) => mockRequire.mockImplementation(async (key: string) => (keys.includes(key) ? null : Response.json({ err: "no" }, { status: 403 })));

beforeEach(() => {
	jest.clearAllMocks();
	principal.mockResolvedValue({ kind: "user", userId: "u-1", organisationId: "org-1", permissions: new Set() });
});

describe("GET /api/security/live/directions", () => {
	it("names the permissions of the live map and the organization traffic map", () => {
		expect(LIVE_DIRECTION_ACCESS).toEqual({ inbound: "compliance.dataprotection.view", outbound: "observability.read" });
	});

	it.each([
		[[LIVE_DIRECTION_ACCESS.inbound, LIVE_DIRECTION_ACCESS.outbound], { inbound: true, outbound: true }],
		[[LIVE_DIRECTION_ACCESS.inbound], { inbound: true, outbound: false }],
		[[LIVE_DIRECTION_ACCESS.outbound], { inbound: false, outbound: true }],
		[[], { inbound: false, outbound: false }],
	])("with %j answers %j", async (keys, expected) => {
		grant(...keys);
		const res = await call();
		expect(res.status).toBe(200);
		expect((await res.json()).data).toEqual(expected);
		expect(mockRequire).toHaveBeenCalledWith(LIVE_DIRECTION_ACCESS.inbound, expect.any(Request));
		expect(mockRequire).toHaveBeenCalledWith(LIVE_DIRECTION_ACCESS.outbound, expect.any(Request));
	});

	it("gives an API key no outbound, as the outbound route refuses keys", async () => {
		principal.mockResolvedValue({ kind: "api_key", userId: "u-1", organisationId: "org-1", permissions: new Set() });
		grant(LIVE_DIRECTION_ACCESS.inbound, LIVE_DIRECTION_ACCESS.outbound);
		expect((await (await call()).json()).data).toEqual({ inbound: true, outbound: false });
	});

	it("treats a failed check as no permission", async () => {
		mockRequire.mockRejectedValue(new Error("down"));
		expect((await (await call()).json()).data).toEqual({ inbound: false, outbound: false });
	});

	it("refuses someone signed out or outside any organization, and checks nothing", async () => {
		principal.mockResolvedValue(null);
		expect((await call()).status).toBe(401);
		principal.mockResolvedValue({ kind: "user", userId: "u-1", permissions: new Set() });
		expect((await call()).status).toBe(403);
		expect(mockRequire).not.toHaveBeenCalled();
	});

	it("is private to the caller", async () => {
		grant();
		expect((await call()).headers.get("Cache-Control")).toBe("private, max-age=60");
	});
});
