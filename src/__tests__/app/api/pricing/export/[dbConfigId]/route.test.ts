jest.mock("next/server", () => ({
	NextResponse: {
		json: jest.fn((body: unknown, init?: { status?: number; headers?: Record<string, string> }) => ({
			status: init?.status ?? 200,
			headers: { get: (key: string) => init?.headers?.[key] ?? null },
			json: async () => body,
		})),
	},
}));

jest.mock("@/lib/audit/route", () => ({
	withAudit: (handler: unknown) => handler,
}));

jest.mock("@/lib/rbac/current", () => ({
	withCurrentOrganisationPermission: jest.fn(
		(_permission: string, handler: unknown) => handler
	),
}));

jest.mock("@/lib/platform/pricing/export", () => ({
	getPricingExport: jest.fn(),
}));

// SHIELD: the path's database config must be the caller's (security
// assessment 2026-11, finding 4): an API key's own bound config, or one the
// session may read in its current project.
jest.mock("@/helpers/server/api-key-binding", () => ({
	bearerToken: jest.fn((headers?: { get(name: string): string | null }) => {
		const value = headers?.get("authorization") || "";
		return value.startsWith("Bearer ") ? value.slice(7) : undefined;
	}),
	getVerifiedApiKey: jest.fn(),
}));

jest.mock("@/lib/db-config", () => ({
	getDBConfigById: jest.fn(),
}));

import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { getDBConfigById } from "@/lib/db-config";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { getPricingExport } from "@/lib/platform/pricing/export";
import { GET } from "@/app/api/pricing/export/[dbConfigId]/route";

const mockedGetPricingExport = getPricingExport as jest.MockedFunction<
	typeof getPricingExport
>;

// Captured before any mock is reset: the wrapping happens once, at
// module-evaluation time (`export const GET = withAudit(
// withCurrentOrganisationPermission(...))`), not per-request. CE's version
// of these wrappers is a no-op pass-through; enterprise editions resolve
// them to real permission + audit checks around this same handler.
const permissionGateCall = (withCurrentOrganisationPermission as jest.Mock).mock
	.calls[0];

describe("GET /api/pricing/export/[dbConfigId]", () => {
	beforeEach(() => {
		mockedGetPricingExport.mockReset();
		(getVerifiedApiKey as jest.Mock).mockReset();
		(getDBConfigById as jest.Mock).mockReset().mockImplementation(async ({ id }: { id: string }) => ({ id }));
	});

	const withHeaders = (headers: Record<string, string>) =>
		({ headers: { get: (name: string) => headers[name.toLowerCase()] ?? null } }) as any;

	it("is gated behind the pricing:export permission key", () => {
		expect(permissionGateCall).toEqual(["pricing:export", expect.any(Function)]);
	});

	it("returns the shared pricing export data with a cache header on success", async () => {
		mockedGetPricingExport.mockResolvedValue({
			data: { chat: { "gpt-4": { promptPrice: 0.01, completionPrice: 0.02 } } },
		});

		const response = await GET(withHeaders({}), { params: Promise.resolve({ dbConfigId: "db-1" }) });

		expect(getPricingExport).toHaveBeenCalledWith("db-1");
		expect(response.status).toBe(200);
		// One tenant's prices: never kept by a shared cache.
		expect(response.headers.get("Cache-Control")).toBe("private, max-age=300");
		await expect(response.json()).resolves.toEqual({
			chat: { "gpt-4": { promptPrice: 0.01, completionPrice: 0.02 } },
		});
	});

	it("passes through the shared function's error status", async () => {
		mockedGetPricingExport.mockResolvedValue({
			error: "Database config not found",
			status: 404,
		});

		const response = await GET(withHeaders({}), { params: Promise.resolve({ dbConfigId: "missing" }) });

		expect(response.status).toBe(404);
		await expect(response.json()).resolves.toEqual({
			error: "Database config not found",
		});
	});

	it("refuses an API key asking for another tenant's database config", async () => {
		(getVerifiedApiKey as jest.Mock).mockResolvedValue({ databaseConfigId: "db-mine" });

		const response = await GET(withHeaders({ authorization: "Bearer key-a" }), { params: Promise.resolve({ dbConfigId: "db-victim" }) });

		expect(response.status).toBe(404);
		expect(getPricingExport).not.toHaveBeenCalled();
	});

	it("refuses a Bearer token that is not a verified, bound key", async () => {
		(getVerifiedApiKey as jest.Mock).mockResolvedValue(undefined);

		const response = await GET(withHeaders({ authorization: "Bearer forged" }), { params: Promise.resolve({ dbConfigId: "db-1" }) });

		expect(response.status).toBe(404);
		expect(getPricingExport).not.toHaveBeenCalled();
	});

	it("serves an API key its own bound database config", async () => {
		(getVerifiedApiKey as jest.Mock).mockResolvedValue({ databaseConfigId: "db-mine" });
		mockedGetPricingExport.mockResolvedValue({ data: {} });

		const response = await GET(withHeaders({ authorization: "Bearer key-a" }), { params: Promise.resolve({ dbConfigId: "db-mine" }) });

		expect(response.status).toBe(200);
		expect(getPricingExport).toHaveBeenCalledWith("db-mine");
		expect(getDBConfigById).not.toHaveBeenCalled();
	});

	it("refuses a session asking for a config outside its current project", async () => {
		(getDBConfigById as jest.Mock).mockResolvedValue(null);

		const response = await GET(withHeaders({}), { params: Promise.resolve({ dbConfigId: "db-victim" }) });

		expect(response.status).toBe(404);
		expect(getPricingExport).not.toHaveBeenCalled();
	});
});
