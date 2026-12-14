jest.mock("@/helpers/server/cron-auth", () => ({
	isValidCronJobRequest: jest.fn(),
}));

jest.mock("@/lib/platform/clickhouse/helpers", () => ({
	runClickhouseMigrations: jest.fn(),
}));

jest.mock("@/utils/asaw", () => jest.fn());

import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runClickhouseMigrations } from "@/lib/platform/clickhouse/helpers";
import asaw from "@/utils/asaw";
import { POST } from "@/app/api/clickhouse/migrate/route";

const request = {} as Request;

describe("POST /api/clickhouse/migrate", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("rejects requests without the cron credential", async () => {
		(isValidCronJobRequest as jest.Mock).mockReturnValue(false);

		const response = await POST(request);

		expect(response.status).toBe(403);
		expect(runClickhouseMigrations).not.toHaveBeenCalled();
	});

	it("runs tenant migrations for cron requests", async () => {
		(isValidCronJobRequest as jest.Mock).mockReturnValue(true);
		(asaw as jest.Mock).mockResolvedValue([null, { ran: true, migrated: 2, failed: [] }]);

		const response = await POST(request);

		expect(runClickhouseMigrations).toHaveBeenCalledTimes(1);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({ ran: true, migrated: 2, failed: [] });
	});
});
