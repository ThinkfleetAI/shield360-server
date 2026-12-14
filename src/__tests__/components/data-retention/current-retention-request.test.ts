/**
 * @jest-environment node
 */

jest.mock("@/components/(playground)/alerts/parts", () => ({
	alertsApi: jest.fn(),
	useScopeKey: jest.fn(),
}));

import { alertsApi } from "@/components/(playground)/alerts/parts";
import { currentRetentionRequest } from "@/components/(playground)/data-retention/data-retention-status";

const api = alertsApi as jest.Mock;

describe("currentRetentionRequest", () => {
	beforeEach(() => api.mockReset());

	it("shares one request per scope between the pill and the notice", async () => {
		api.mockResolvedValue({ storesContent: false, noticeSince: null });
		const a = currentRetentionRequest("p1|prod", 1_000);
		const b = currentRetentionRequest("p1|prod", 1_500);
		expect(a).toBe(b);
		await a;
		expect(api).toHaveBeenCalledTimes(1);
	});

	it("asks again for another scope, and once the share window ends", () => {
		api.mockResolvedValue({ storesContent: false, noticeSince: null });
		currentRetentionRequest("p2|prod", 10_000);
		currentRetentionRequest("p3|prod", 10_001);
		currentRetentionRequest("p3|prod", 50_000);
		expect(api).toHaveBeenCalledTimes(3);
	});

	it("does not keep a failed request", async () => {
		api.mockRejectedValueOnce(new Error("down")).mockResolvedValue({ storesContent: true, noticeSince: null });
		await expect(currentRetentionRequest("p4|prod", 100_000)).rejects.toThrow("down");
		await expect(currentRetentionRequest("p4|prod", 100_001)).resolves.toMatchObject({ storesContent: true });
		expect(api).toHaveBeenCalledTimes(2);
	});
});
