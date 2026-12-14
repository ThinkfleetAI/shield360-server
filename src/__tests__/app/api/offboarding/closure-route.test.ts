/**
 * @jest-environment node
 */
jest.mock("server-only", () => ({}));

const mockOwner = jest.fn();
const mockMember = jest.fn();
const mockIsOwner = jest.fn();
jest.mock("@/lib/offboarding/ownership", () => ({
	currentOrganisationOwner: () => mockOwner(),
	currentOrganisationMember: () => mockMember(),
	isOrganisationOwner: (...a: unknown[]) => mockIsOwner(...a),
}));
const mockClose = jest.fn();
const mockReopen = jest.fn();
const mockLifecycle = jest.fn();
jest.mock("@/lib/offboarding/lifecycle", () => ({
	RETENTION_DAYS: 30,
	closeOrganisation: (...a: unknown[]) => mockClose(...a),
	reopenOrganisation: (...a: unknown[]) => mockReopen(...a),
	organisationLifecycle: (...a: unknown[]) => mockLifecycle(...a),
}));
const mockDelete = jest.fn();
jest.mock("@/lib/offboarding/deletion", () => ({ deleteOrganisationData: (...a: unknown[]) => mockDelete(...a) }));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
const mockOrg = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { organisation: { findUnique: (...a: unknown[]) => mockOrg(...a) } };
	},
}));

import { DELETE, GET, POST } from "@/app/api/organisation/closure/route";

const post = (body: string) => new Request("http://x/api/organisation/closure", { method: "POST", body });

const env = { ...process.env };
beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...env };
	mockOrg.mockResolvedValue({ name: "Acme Ltd" });
	mockClose.mockResolvedValue({ changed: true, lifecycle: { status: "closing" } });
	mockLifecycle.mockResolvedValue({ status: "active" });
});
afterAll(() => {
	process.env = env;
});

describe("closing an organization", () => {
	it("refuses anyone but the owner", async () => {
		mockOwner.mockResolvedValue(null);
		expect((await POST(post(JSON.stringify({ confirm: "Acme Ltd" })))).status).toBe(403);
		expect((await DELETE()).status).toBe(403);
		expect(mockClose).not.toHaveBeenCalled();
		expect(mockReopen).not.toHaveBeenCalled();
	});

	it("answers 400 to malformed JSON", async () => {
		mockOwner.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		expect((await POST(post("{nope"))).status).toBe(400);
		expect((await POST(post("[]"))).status).toBe(400);
	});

	it("needs the organization's name typed exactly", async () => {
		mockOwner.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		expect((await POST(post(JSON.stringify({ confirm: "acme" })))).status).toBe(400);
		expect((await POST(post(JSON.stringify({})))).status).toBe(400);
		expect(mockClose).not.toHaveBeenCalled();
	});

	it("closes only the caller's own organization, on a 30-day schedule in the cloud", async () => {
		process.env.SHIELD360_EDITION = "cloud";
		mockOwner.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		const response = await POST(post(JSON.stringify({ confirm: "Acme Ltd", immediate: true, organisationId: "org2" })));
		expect(response.status).toBe(200);
		expect(mockClose).toHaveBeenCalledWith({ organisationId: "org1", reason: "owner_closed", actorUserId: "u1", immediate: false });
		expect(mockDelete).not.toHaveBeenCalled();
	});

	it("self-hosted: may delete at once, still through the deletion job's checks", async () => {
		delete process.env.SHIELD360_EDITION;
		mockOwner.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockDelete.mockResolvedValue({ status: "held", holds: 1 });
		const response = await POST(post(JSON.stringify({ confirm: "Acme Ltd", immediate: true })));
		expect(mockClose).toHaveBeenCalledWith(expect.objectContaining({ immediate: true }));
		expect(mockDelete).toHaveBeenCalledWith("org1");
		expect((await response.json()).data.deletion).toBe("held");
	});
});

describe("cancelling a closure", () => {
	it("reopens the owner's organization", async () => {
		mockOwner.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockReopen.mockResolvedValue(true);
		expect((await DELETE()).status).toBe(200);
		expect(mockReopen).toHaveBeenCalledWith("org1");
	});

	it("is a conflict when the organization is not closing", async () => {
		mockOwner.mockResolvedValue({ organisationId: "org1", userId: "u1" });
		mockReopen.mockResolvedValue(false);
		expect((await DELETE()).status).toBe(409);
	});
});

describe("closure status", () => {
	it("is visible to every member, with whether they may manage it", async () => {
		mockMember.mockResolvedValue({ organisationId: "org1", userId: "u2" });
		mockIsOwner.mockResolvedValue(false);
		const body = await (await GET()).json();
		expect(body.data).toMatchObject({ status: "active", canManage: false, retentionDays: 30 });
	});

	it("refuses a caller with no organization", async () => {
		mockMember.mockResolvedValue(null);
		expect((await GET()).status).toBe(403);
	});
});
