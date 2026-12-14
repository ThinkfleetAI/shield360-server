/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/providers/refresh", () => ({ refreshAllTenants: jest.fn() }));

import { POST } from "@/app/api/pricing/catalog-refresh/route";
import { refreshAllTenants } from "@/lib/platform/providers/refresh";

function request(headers: Record<string, string>): Request {
	return { headers: { get: (name: string) => headers[name] ?? headers[name.toLowerCase()] ?? null }, method: "POST" } as unknown as Request;
}

describe("POST /api/pricing/catalog-refresh", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		delete process.env.CRON_JOB_SECRET;
	});

	it("refuses a caller without the cron header", async () => {
		const response = await POST(request({}));
		expect(response.status).toBe(401);
		expect(refreshAllTenants).not.toHaveBeenCalled();
	});

	it("refuses the wrong secret when one is configured", async () => {
		process.env.CRON_JOB_SECRET = "expected-value";
		const response = await POST(request({ "X-CRON-JOB": "true" }));
		expect(response.status).toBe(401);
	});

	it("runs the refresh and summarizes each tenant for the scheduler's log", async () => {
		(refreshAllTenants as jest.Mock).mockResolvedValue({
			ran: true,
			url: "http://mirror.test/prices.json",
			tenants: 2,
			refreshed: [
				{
					databaseConfigId: "db-1",
					list: { imported: 3, updated: 1, protected: 2, held: [{}], skipped: 0, providersImported: 0, providersSkipped: 0 },
					gateway: { imported: 1, updated: 0, protected: 0, held: [], skipped: 0, providersImported: 0, providersSkipped: 0 },
					errors: [],
				},
			],
		});
		const response = await POST(request({ "X-CRON-JOB": "true" }));
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			ran: true,
			url: "http://mirror.test/prices.json",
			tenants: 2,
			refreshed: [{ databaseConfigId: "db-1", imported: 4, updated: 1, protected: 2, held: 1, errors: [] }],
		});
	});

	it("says when another worker holds the job", async () => {
		(refreshAllTenants as jest.Mock).mockResolvedValue({ ran: false, heldBy: "other:1", tenants: 0, refreshed: [] });
		const body = await (await POST(request({ "X-CRON-JOB": "true" }))).json();
		expect(body).toMatchObject({ ran: false, heldBy: "other:1" });
	});
});
