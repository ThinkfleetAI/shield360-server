import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 */

// SHIELD: product modules — platform tooling for sales-led deals:
// /api/admin/organisations/[id]/modules. Only a platform administrator, only
// in the hosted SaaS, malformed input refused, every change audited in the
// target organisation.

const mockChannel = { value: "hosted" as string | null };
const mockGrants: Record<string, unknown>[] = [];
const mockApplied: unknown[] = [];

jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/modules/entitlements", () => ({
	moduleChannel: () => mockChannel.value,
	invalidateEntitlements: jest.fn(),
	entitlementsFor: jest.fn(async () => ({ modules: ["developer"], known: true, grants: [] })),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisation: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => (where.id === "org-1" ? { id: "org-1" } : null)) },
		organisationModuleGrant: { findMany: jest.fn(async () => mockGrants) },
		$transaction: jest.fn(async (fn: (tx: unknown) => Promise<void>) =>
			fn({
				organisationModuleGrant: {
					deleteMany: jest.fn(async () => ({ count: 0 })),
					createMany: jest.fn(async (args: unknown) => mockApplied.push(args)),
					updateMany: jest.fn(async (args: unknown) => mockApplied.push(args)),
				},
			})
		),
	},
}));
const mockAudit = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/audit/record", () => ({
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "u-admin", organisationId: "own-org" })),
	writeAuditEvent: (...a: unknown[]) => mockAudit(...a),
}));

import { GET, PUT } from "@/app/api/admin/organisations/[id]/modules/route";
import { parseGrantChange } from "@/lib/modules/grants";
import { getCurrentUser } from "@/lib/session";

const user = getCurrentUser as jest.Mock;
const ctx = (id = "org-1") => ({ params: { id } });
const put = (body: string, id = "org-1") =>
	PUT(new Request(`http://x/api/admin/organisations/${id}/modules`, { method: "PUT", headers: { "content-type": "application/json" }, body }), routeContext(ctx(id)));
const saved = process.env.SHIELD360_PLATFORM_ADMINS;

beforeEach(() => {
	jest.clearAllMocks();
	mockApplied.length = 0;
	mockChannel.value = "hosted";
	process.env.SHIELD360_PLATFORM_ADMINS = "ops@shield360.test";
	process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u-admin";
	user.mockResolvedValue({ id: "u-admin", email: "ops@shield360.test" });
});
afterAll(() => {
	if (saved === undefined) delete process.env.SHIELD360_PLATFORM_ADMINS;
	else process.env.SHIELD360_PLATFORM_ADMINS = saved;
	delete process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS;
});

describe("who may set modules", () => {
	it("needs a session", async () => {
		user.mockResolvedValue(null);
		expect((await GET(new Request("http://x"), routeContext(ctx()))).status).toBe(401);
	});

	it("refuses an organization owner who is not a platform administrator", async () => {
		user.mockResolvedValue({ id: "u1", email: "owner@acme.test" });
		expect((await put(JSON.stringify({ manual: [{ module: "finance" }] }))).status).toBe(403);
		expect(mockApplied).toHaveLength(0);
	});

	it("is refused on a self-hosted deployment, whose modules come from licenses", async () => {
		mockChannel.value = "self-hosted";
		expect((await put(JSON.stringify({ manual: [] }))).status).toBe(409);
	});

	it("validates the organization id", async () => {
		expect((await put(JSON.stringify({ manual: [] }), "bad id!")).status).toBe(400);
		expect((await put(JSON.stringify({ manual: [] }), "org-unknown")).status).toBe(404);
	});
});

describe("setting modules", () => {
	it.each(["{", "not json", ""])("answers malformed JSON %p with 400", async (body) => {
		expect((await put(body)).status).toBe(400);
	});

	it("writes manual grants and ends the grandfathered ones, auditing in the target organization", async () => {
		const res = await put(JSON.stringify({ manual: [{ module: "finance", seats: 50, endsAt: "2027-10-31", note: "Order 1042" }], endGrandfathered: "2027-01-31" }));
		expect(res.status).toBe(200);
		expect(mockApplied[0]).toMatchObject({ data: [{ organisationId: "org-1", module: "finance", source: "manual", seats: 50, createdByUserId: "u-admin" }] });
		expect(mockApplied[1]).toMatchObject({ where: { organisationId: "org-1", source: "grandfathered" } });
		expect(mockAudit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "organisation.modules.update", targetId: "org-1" }),
			expect.objectContaining({ organisationId: "org-1", actorId: "u-admin" }),
			expect.anything()
		);
	});
});

describe("parseGrantChange", () => {
	it.each([
		[null],
		[[]],
		[{}],
		[{ manual: [{ module: "payroll" }] }],
		[{ manual: [{ module: "finance" }, { module: "finance" }] }],
		[{ manual: [{ module: "finance", seats: 0 }] }],
		[{ manual: [{ module: "finance", startsAt: "2027-01-01", endsAt: "2026-01-01" }] }],
		[{ manual: [{ module: "finance", endsAt: "tomorrow" }] }],
		[{ manual: [], endGrandfathered: 12 }],
	])("refuses %p", (body) => {
		expect(parseGrantChange(body)[0]).toEqual(expect.any(String));
	});

	it("reads dates as UTC days and keeps null as no end", () => {
		const [error, change] = parseGrantChange({ manual: [{ module: "security", startsAt: "2026-11-01" }], endGrandfathered: null });
		expect(error).toBeNull();
		expect(change?.manual[0]).toMatchObject({ module: "security", startsAt: new Date("2026-11-01T00:00:00.000Z"), endsAt: null, seats: null });
		expect(change?.endGrandfathered).toBeNull();
	});
});
