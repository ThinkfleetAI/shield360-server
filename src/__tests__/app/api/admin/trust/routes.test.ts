/** @jest-environment node */
// SHIELD: trust center — the admin routes are for platform administrators in
// the cloud only; an organization owner with every permission is refused.
// Malformed input is a 400, an achieved status needs its note, and a draft
// policy cannot be approved.
type Row = Record<string, any>;
const mockPolicyRows: Row[] = [];
const mockComplianceRows: Row[] = [];
const mockRequestRows: Row[] = [];
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseWhenLicenseReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "u-admin", organisationId: "own-org" })),
	writeAuditEvent: jest.fn(async () => undefined),
	outcomeOf: (status: number) => (status < 400 ? "success" : status === 403 ? "denied" : "failed"),
	organisationOfConfig: jest.fn(async () => null),
}));
jest.mock("@/lib/prisma", () => {
	const client = {
		trustComplianceStatus: {
			findMany: jest.fn(async () => mockComplianceRows),
			upsert: jest.fn(async ({ create }: { create: Row }) => {
				mockComplianceRows.push({ ...create, updatedAt: new Date() });
				return create;
			}),
		},
		trustPolicyState: {
			findMany: jest.fn(async () => mockPolicyRows),
			findUnique: jest.fn(async () => null),
			upsert: jest.fn(async ({ create }: { create: Row }) => create),
		},
		trustAccessRequest: {
			findMany: jest.fn(async () => mockRequestRows),
			updateMany: jest.fn(async ({ where }: { where: Row }) => ({ count: mockRequestRows.filter((r) => r.id === where.id).length })),
		},
		controlStatusSnapshot: { findFirst: jest.fn(async () => null), findMany: jest.fn(async () => []) },
		databaseConfig: { findFirst: jest.fn(async () => null) },
		user: { findUnique: jest.fn(async () => null) },
	};
	return { __esModule: true, default: client, prisma: client };
});

import { GET } from "@/app/api/admin/trust/route";
import { PUT as putCompliance } from "@/app/api/admin/trust/compliance/route";
import { PUT as putPolicy } from "@/app/api/admin/trust/policies/route";
import { PATCH as patchRequest } from "@/app/api/admin/trust/access-requests/[id]/route";
import { getCurrentUser } from "@/lib/session";

const user = getCurrentUser as jest.Mock;
const ADMIN = { id: "u-admin", email: "ops@shield360.test" };
const OWNER = { id: "u-owner", email: "owner@acme.test", role: "owner", permissions: ["*"] };
const REQUEST_ID = "clx1abcdefghijklmnopqrst";
const saved = { ...process.env };

const json = (method: string, url: string, body: string) => new Request(`http://x${url}`, { method, headers: { "content-type": "application/json" }, body });
const compliance = (body: string) => putCompliance(json("PUT", "/api/admin/trust/compliance", body));
const policy = (body: string) => putPolicy(json("PUT", "/api/admin/trust/policies", body));
const review = (id: string, body: string) => patchRequest(json("PATCH", `/api/admin/trust/access-requests/${id}`, body), { params: Promise.resolve({ id }) });

beforeEach(() => {
	jest.clearAllMocks();
	mockPolicyRows.length = 0;
	mockComplianceRows.length = 0;
	mockRequestRows.length = 0;
	process.env.SHIELD360_EDITION = "cloud";
	process.env.SHIELD360_PLATFORM_ADMIN_USER_IDS = "u-admin";
	delete process.env.SHIELD360_TRUST_ORG_ID;
	user.mockResolvedValue(ADMIN);
});
afterAll(() => {
	process.env = saved;
});

describe("who may change the trust center", () => {
	it("needs a session", async () => {
		user.mockResolvedValue(null);
		expect((await GET()).status).toBe(401);
		expect((await compliance(JSON.stringify({ key: "soc2_type1", status: "planned" }))).status).toBe(401);
	});

	it("refuses an organization owner with every permission", async () => {
		user.mockResolvedValue(OWNER);
		for (const res of [
			await GET(),
			await compliance(JSON.stringify({ key: "soc2_type1", status: "achieved", note: "x" })),
			await policy(JSON.stringify({ slug: "cryptography", approved: false, access: "public" })),
			await review(REQUEST_ID, JSON.stringify({ status: "approved" })),
		]) {
			expect(res.status).toBe(403);
		}
	});

	it("does not exist outside the cloud edition", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		expect((await GET()).status).toBe(404);
		expect((await compliance(JSON.stringify({ key: "soc2_type1", status: "planned" }))).status).toBe(404);
	});
});

describe("what a platform administrator sees and changes", () => {
	it("lists the defaults, the drafts and the setup without any secret", async () => {
		process.env.SHIELD360_TRUST_BOT_CHECK_SECRET = "not-a-valid-secret";
		const res = await GET();
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.compliance.map((c: Row) => c.status)).not.toContain("achieved");
		expect(data.policies.every((p: Row) => p.draft && p.visibility === "coming_soon")).toBe(true);
		expect(data.setup).toEqual({ trustOrganization: false, controls: false, controlsAsOf: null, controlCount: 0, botCheck: false, host: null });
		expect(JSON.stringify(data)).not.toContain("not-a-valid-secret");
		delete process.env.SHIELD360_TRUST_BOT_CHECK_SECRET;
	});

	it("answers 400 for malformed JSON and invalid values", async () => {
		expect((await compliance("{nope")).status).toBe(400);
		expect((await compliance(JSON.stringify({ key: "soc2_type1", status: "certified" }))).status).toBe(400);
		expect((await policy("{nope")).status).toBe(400);
		expect((await policy(JSON.stringify({ slug: "unknown", approved: true, access: "public" }))).status).toBe(400);
		expect((await review(REQUEST_ID, "{nope")).status).toBe(400);
		expect((await review("../x", JSON.stringify({ status: "approved" }))).status).toBe(400);
		expect((await review(REQUEST_ID, JSON.stringify({ status: "deleted" }))).status).toBe(400);
	});

	it("needs a note naming the report before saying a certification is achieved", async () => {
		const res = await compliance(JSON.stringify({ key: "soc2_type1", status: "achieved" }));
		expect(res.status).toBe(400);
		expect((await compliance(JSON.stringify({ key: "iso_42001", status: "audit_in_progress", note: "Stage 1 booked" }))).status).toBe(200);
	});

	it("refuses to approve a policy whose text is still a draft, and allows withdrawing one", async () => {
		expect((await policy(JSON.stringify({ slug: "cryptography", approved: true, access: "public" }))).status).toBe(409);
		expect((await policy(JSON.stringify({ slug: "cryptography", approved: false, access: "request" }))).status).toBe(200);
	});

	it("records a decision on a request, and 404s an unknown one", async () => {
		mockRequestRows.push({ id: REQUEST_ID });
		expect((await review(REQUEST_ID, JSON.stringify({ status: "approved" }))).status).toBe(200);
		expect((await review("clx1zzzzzzzzzzzzzzzzzzzz", JSON.stringify({ status: "declined" }))).status).toBe(404);
	});
});
