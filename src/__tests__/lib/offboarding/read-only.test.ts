/**
 * @jest-environment node
 */
const mockUser = jest.fn();
jest.mock("@/lib/session", () => ({ getCurrentUser: () => mockUser() }));
const mockFindFirst = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { organisationUser: { findFirst: (...a: unknown[]) => mockFindFirst(...a) } };
	},
}));
const mockOrgReadOnly = jest.fn();
const mockConfigReadOnly = jest.fn();
jest.mock("@/lib/offboarding/lifecycle", () => ({
	isOrganisationReadOnly: (...a: unknown[]) => mockOrgReadOnly(...a),
	isDatabaseConfigReadOnly: (...a: unknown[]) => mockConfigReadOnly(...a),
}));

// SHIELD: "key-1" is a live key bound to "cfg1".
jest.mock("@/lib/platform/api-keys", () => ({
	getAPIKeyInfo: jest.fn(async ({ apiKey }: { apiKey: string }) =>
		apiKey === "key-1" ? [null, { id: "k1", databaseConfigId: "cfg1" }] : [null, null]
	),
}));

import { allowedWhileClosing, refuseWhenReadOnly } from "@/lib/offboarding/read-only";

beforeEach(() => {
	jest.clearAllMocks();
	mockUser.mockResolvedValue({ id: "u1" });
	mockFindFirst.mockResolvedValue({ organisationId: "org1" });
});

describe("a closing organization is read-only", () => {
	it("refuses a change", async () => {
		mockOrgReadOnly.mockResolvedValue(true);
		const refused = await refuseWhenReadOnly(new Request("http://x/api/collector/policy", { method: "PUT" }));
		expect(refused?.status).toBe(403);
		expect(mockOrgReadOnly).toHaveBeenCalledWith("org1");
	});

	it("lets an active organization change things", async () => {
		mockOrgReadOnly.mockResolvedValue(false);
		expect(await refuseWhenReadOnly(new Request("http://x/api/collector/policy", { method: "PUT" }))).toBeNull();
	});

	it("still allows export, canceling the closure, erasure requests and releasing a legal hold", async () => {
		mockOrgReadOnly.mockResolvedValue(true);
		for (const path of ["/api/organisation/export", "/api/organisation/closure", "/api/visibility/person-data", "/api/compliance/legal-holds/abc"]) {
			expect(await refuseWhenReadOnly(new Request(`http://x${path}`, { method: "POST" }))).toBeNull();
		}
		expect(allowedWhileClosing("/api/organisation/exported-thing")).toBe(false);
	});

	it("follows an API key to its config's organization", async () => {
		mockConfigReadOnly.mockResolvedValue(true);
		const request = new Request("http://x/api/prompt", {
			method: "POST",
			headers: { authorization: "Bearer key-1", "x-database-config-id": "cfg1" },
		});
		const refused = await refuseWhenReadOnly(request);
		expect(mockConfigReadOnly).toHaveBeenCalledWith("cfg1");
		expect(refused?.status).toBe(403);
	});

	// SHIELD: a forged binding header names nobody's config; the session's
	// organisation decides.
	it("ignores a binding header no live key backs", async () => {
		mockOrgReadOnly.mockResolvedValue(true);
		mockConfigReadOnly.mockResolvedValue(false);
		const request = new Request("http://x/api/prompt", { method: "POST", headers: { "x-database-config-id": "open-cfg" } });
		const refused = await refuseWhenReadOnly(request);
		expect(mockConfigReadOnly).not.toHaveBeenCalled();
		expect(refused?.status).toBe(403);
	});
});
