/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/connectors/inspection/scheduled", () => ({
	runScheduledInspection: jest.fn().mockResolvedValue({ tenants: 1, findings: 0, failed: 0 }),
}));
jest.mock("@/helpers/server/cron-auth", () => ({
	isValidCronJobRequest: (request: Request) => request.headers.get("X-CRON-JOB") === "scheduler",
}));

import { POST } from "@/app/api/inspection/cron/scan/route";
import { runScheduledInspection } from "@/lib/platform/connectors/inspection/scheduled";

describe("POST /api/inspection/cron/scan", () => {
	beforeEach(() => jest.clearAllMocks());

	it("refuses anything the scheduler did not send", async () => {
		const res = await POST(new Request("http://localhost/api/inspection/cron/scan", { method: "POST" }));
		expect(res.status).toBe(401);
		expect(runScheduledInspection).not.toHaveBeenCalled();
	});

	it("runs the scan for the scheduler", async () => {
		const res = await POST(
			new Request("http://localhost/api/inspection/cron/scan", { method: "POST", headers: { "X-CRON-JOB": "scheduler" } })
		);
		expect(res.status).toBe(200);
		expect(runScheduledInspection).toHaveBeenCalled();
	});
});
