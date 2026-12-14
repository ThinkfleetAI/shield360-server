const mockContentPolicyFor = jest.fn();
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: (...args: unknown[]) => mockContentPolicyFor(...args),
}));
const mockGetDBConfigByUser = jest.fn();
jest.mock("@/lib/db-config", () => ({
	getDBConfigByUser: (...args: unknown[]) => mockGetDBConfigByUser(...args),
}));

import { CONTENT_STORAGE_ENV, mayStoreContent } from "@/lib/platform/retention/content-policy";
import { DEFAULT_DATA_RETENTION } from "@/lib/platform/retention/model";

const FLAG_ON = { [CONTENT_STORAGE_ENV]: "true" };
const FLAG_OFF = {};

function policy(storeContent: boolean, extra: Record<string, unknown> = {}) {
	return {
		tenantId: "cfg-1",
		organisationId: "org-1",
		settings: { ...DEFAULT_DATA_RETENTION, storeContent },
		contentCapture: "metadata",
		...extra,
	};
}

beforeEach(() => {
	jest.clearAllMocks();
	mockGetDBConfigByUser.mockResolvedValue({ id: "cfg-current" });
});

describe("mayStoreContent: deployment flag AND the organization's setting", () => {
	it("stores nothing when the organization is off, even with the deployment flag on", async () => {
		mockContentPolicyFor.mockResolvedValue(policy(false));
		expect(await mayStoreContent("cfg-1", FLAG_ON)).toBe(false);
		expect(mockContentPolicyFor).toHaveBeenCalledWith("cfg-1");
	});

	it("stores nothing when the deployment flag is off, even with the organization on", async () => {
		mockContentPolicyFor.mockResolvedValue(policy(true));
		expect(await mayStoreContent("cfg-1", FLAG_OFF)).toBe(false);
		expect(await mayStoreContent("cfg-1", { [CONTENT_STORAGE_ENV]: "1" })).toBe(false);
		// The kill switch is checked first: no policy lookup at all.
		expect(mockContentPolicyFor).not.toHaveBeenCalled();
	});

	it("stores content when both allow it", async () => {
		mockContentPolicyFor.mockResolvedValue(policy(true));
		expect(await mayStoreContent("cfg-1", FLAG_ON)).toBe(true);
		expect(await mayStoreContent("cfg-1", { [CONTENT_STORAGE_ENV]: " TRUE " })).toBe(true);
	});

	it("follows the environment's effective setting (an override that stores less wins)", async () => {
		// contentPolicyFor already returns the organisation's setting made stricter by the override.
		mockContentPolicyFor.mockResolvedValue(policy(false, { tenantId: "cfg-prod" }));
		expect(await mayStoreContent("cfg-prod", FLAG_ON)).toBe(false);
	});

	it("stores nothing when the environment is in no organization", async () => {
		mockContentPolicyFor.mockResolvedValue(policy(true, { organisationId: null }));
		expect(await mayStoreContent("cfg-orphan", FLAG_ON)).toBe(false);
	});

	it("stores nothing when the setting could not be read", async () => {
		mockContentPolicyFor.mockResolvedValue(policy(true, { fallback: true }));
		expect(await mayStoreContent("cfg-1", FLAG_ON)).toBe(false);
	});

	it("resolves the caller's current environment when no tenant is given", async () => {
		mockContentPolicyFor.mockResolvedValue(policy(true, { tenantId: "cfg-current" }));
		expect(await mayStoreContent(undefined, FLAG_ON)).toBe(true);
		expect(mockGetDBConfigByUser).toHaveBeenCalledWith(true);
		expect(mockContentPolicyFor).toHaveBeenCalledWith("cfg-current");
	});

	it.each([
		["there is no session", () => mockGetDBConfigByUser.mockRejectedValue(new Error("unauthorized"))],
		["there is no current environment", () => mockGetDBConfigByUser.mockResolvedValue(undefined)],
		["the environment has no id", () => mockGetDBConfigByUser.mockResolvedValue({})],
	])("stores nothing when the tenant cannot be resolved (%s)", async (_label, arrange) => {
		arrange();
		mockContentPolicyFor.mockResolvedValue(policy(true));
		expect(await mayStoreContent(undefined, FLAG_ON)).toBe(false);
		expect(mockContentPolicyFor).not.toHaveBeenCalled();
	});
});
