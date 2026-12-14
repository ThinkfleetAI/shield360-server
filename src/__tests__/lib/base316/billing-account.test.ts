// SHIELD: plans — Base316's billing components are shown only when they would
// show this organisation's own billing, never another organisation's.

const mockCustomerByExternalId = jest.fn();

jest.mock("@/lib/base316/api", () => ({
	customerByExternalId: (...a: unknown[]) => mockCustomerByExternalId(...a),
}));
jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.example.test", publishableKey: "pk_test", secretKey: "sk_test" }),
}));

import { billingAccountFor } from "@/lib/base316/billing-account";

const respond = (body: unknown, ok = true) =>
	Promise.resolve({ ok, json: () => Promise.resolve(body) } as Response);

describe("whose billing Base316's components would show", () => {
	const fetchMock = jest.fn();

	beforeEach(() => {
		fetchMock.mockReset();
		mockCustomerByExternalId.mockReset();
		global.fetch = fetchMock as unknown as typeof fetch;
		mockCustomerByExternalId.mockResolvedValue({ id: "cus_org" });
	});

	it("is this organization when the session resolves to the organization's customer", async () => {
		fetchMock.mockReturnValue(respond({ customer: { id: "cus_org" }, subscription: null }));
		await expect(billingAccountFor("org-1", "session-token")).resolves.toBe("this-organisation");
		expect(mockCustomerByExternalId).toHaveBeenCalledWith("org-1");
		expect(fetchMock).toHaveBeenCalledWith(
			"https://api.example.test/v1/me/subscription",
			expect.objectContaining({
				headers: { authorization: "Bearer pk_test", "x-base316-session": "session-token" },
			})
		);
	});

	it("is another account when the session resolves to a different customer", async () => {
		fetchMock.mockReturnValue(respond({ customer: { id: "cus_personal" }, subscription: { id: "sub_1" } }));
		await expect(billingAccountFor("org-1", "session-token")).resolves.toBe("another-account");
	});

	it("is another account when the session has no customer at all", async () => {
		fetchMock.mockReturnValue(respond({ customer: null, subscription: null }));
		await expect(billingAccountFor("org-1", "session-token")).resolves.toBe("another-account");
	});

	it("is unknown without a session, a reachable Base316, or an organization customer", async () => {
		await expect(billingAccountFor("org-1", null)).resolves.toBe("unknown");
		expect(fetchMock).not.toHaveBeenCalled();

		fetchMock.mockReturnValue(respond({}, false));
		await expect(billingAccountFor("org-1", "session-token")).resolves.toBe("unknown");

		fetchMock.mockRejectedValue(new Error("timeout"));
		await expect(billingAccountFor("org-1", "session-token")).resolves.toBe("unknown");

		fetchMock.mockReturnValue(respond({ customer: { id: "cus_org" } }));
		mockCustomerByExternalId.mockResolvedValue(null);
		await expect(billingAccountFor("org-1", "session-token")).resolves.toBe("unknown");
	});
});
