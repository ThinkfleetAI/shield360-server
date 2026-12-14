/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/ai-code/run", () => ({
	walkDueRepositories: jest.fn(),
}));

import { POST } from "@/app/api/ai-code/cron/route";
import { walkDueRepositories } from "@/lib/platform/ai-code/run";

function request(headers: Record<string, string>): Request {
	return { headers: { get: (name: string) => headers[name] ?? headers[name.toLowerCase()] ?? null }, method: "POST" } as unknown as Request;
}

describe("POST /api/ai-code/cron", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		delete process.env.CRON_JOB_SECRET;
	});

	it("refuses a caller without the cron header", async () => {
		const response = await POST(request({}));
		expect(response.status).toBe(401);
		expect(walkDueRepositories).not.toHaveBeenCalled();
	});

	it("walks the repositories that are due for the scheduler", async () => {
		(walkDueRepositories as jest.Mock).mockResolvedValue({ ran: ["scanner:1"], skipped: 2 });
		const response = await POST(request({ "X-CRON-JOB": "true" }));
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({ ran: ["scanner:1"], skipped: 2 });
	});
});
