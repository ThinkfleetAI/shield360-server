/**
 * @jest-environment node
 */
// SHIELD: an API key's SIEM project comes from the key's own database config,
// never from a binding header the key does not back.
const mockConfigFindFirst = jest.fn();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { databaseConfig: { findFirst: (...a: unknown[]) => mockConfigFindFirst(...a) } },
}));
const mockPrincipal = jest.fn();
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: (...a: unknown[]) => mockPrincipal(...a) }));
jest.mock("@/lib/platform/api-keys", () => ({
	getAPIKeyInfo: jest.fn(async ({ apiKey }: { apiKey: string }) =>
		apiKey === "key-a" ? [null, { id: "k1", databaseConfigId: "config-a" }] : [null, null]
	),
}));

import { resolveSiemContext } from "@/lib/platform/siem/store";

const keyed = (bound: string) =>
	new Request("http://x/api/siem/destinations", {
		headers: { authorization: "Bearer key-a", "x-database-config-id": bound },
	});

beforeEach(() => {
	jest.clearAllMocks();
	mockPrincipal.mockResolvedValue({ kind: "api_key", userId: "u1", organisationId: "org-1" });
	mockConfigFindFirst.mockResolvedValue({ projectId: "proj-a" });
});

describe("resolveSiemContext for an API key", () => {
	it("uses the key's own config's project", async () => {
		await expect(resolveSiemContext(keyed("config-a"))).resolves.toEqual({
			organisationId: "org-1",
			projectId: "proj-a",
			userId: "u1",
		});
		expect(mockConfigFindFirst).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: "config-a", project: { organisationId: "org-1" } } })
		);
	});

	it("never looks up a config the key is not bound to", async () => {
		const ctx = await resolveSiemContext(keyed("config-b"));
		expect(mockConfigFindFirst).not.toHaveBeenCalled();
		expect(ctx?.projectId).toBeNull();
	});
});
